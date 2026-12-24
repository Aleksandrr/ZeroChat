/**
 * Media resolver — unified source of attachment bytes (audit rec. P1-2).
 *
 * An attachment can now materialize its content three ways, in priority
 * order:
 *   1. `attachment.data`       — inline base64 inside the decrypted
 *                                message JSON (classic path, small files);
 *   2. local plaintext cache   — the sender's own just-uploaded blob
 *                                (instant echo without a roundtrip);
 *   3. `attachment.mediaId`    — download the ciphertext from
 *                                /api/media/:id and decrypt it with the
 *                                AES-GCM key from the message JSON.
 *
 * Downloaded plaintext is persisted in the existing IndexedDB attachment
 * cache (keyed by contentHash) — the same dedup store the classic path
 * uses — so a media is fetched and decrypted at most once per device.
 */

import { useCallback, useEffect, useRef, useState } from 'react';

import { t } from '@/i18n';
import { getCommandBus } from '@/lib/command-bus';
import {
  canAcceptAttachment,
  refreshDeviceStorageUsage,
  releaseAttachmentReservation,
  reserveAttachmentBytes,
  storeAttachmentWithinQuota,
} from '@/lib/media/attachment-store';
import { MediaStorageFullError } from '@/lib/media/device-storage';
import { base64ToBytes,decryptMediaBlob } from '@/lib/media/media-crypto';
import { getAttachment } from '@/lib/messages/attachments';
import { fileLogger } from '@/lib/utils/file-logger';
import { downloadMedia, MediaError } from '@/services/media';
import type { Attachment } from '@/types';

// ==================== Local (in-memory) plaintext cache ====================

/**
 * mediaId → plaintext Blob for the CURRENT session's own uploads. The
 * sender just had the file in hand — re-downloading and re-decrypting it
 * for the local echo would be pure waste.
 */
const localPlaintextCache = new Map<string, Blob>();

/** Called by the upload pipeline right after a successful upload. */
export function cacheLocalMedia(mediaId: string, plaintextBlob: Blob): void {
  localPlaintextCache.set(mediaId, plaintextBlob);
}

// ==================== In-flight dedup ====================

const inFlight = new Map<string, Promise<Uint8Array>>();

// ==================== Background prefetch (relay capture) ====================

// The server is a TRANSIT RELAY (owner directive 2026-09-19): streamed
// media is dropped once every participant device has fetched it (or after
// the 30-day TTL). The DEVICES are the storage — so every incoming media
// must be captured into the IndexedDB cache while it is still relayed.
// This prefetch is what makes multi-device keep working after the relay
// drops the blob: the second device grabs its copy on receipt.

const prefetchFailed = new Set<string>();
/** Отказано из-за квоты хранилища девайса (не ретраим в этой сессии). */
const prefetchRefused = new Set<string>();
let prefetchChain: Promise<void> = Promise.resolve();

/**
 * Контекст отказа для тоста отправителю: кто отправил вложение и в каком
 * чате/сообщении — чтобы командная шина адресовала уведомление автору.
 */
export interface PrefetchRefusalContext {
  /** Автор вложения — адресат команды media.delivery_refused. */
  senderId: string;
  /** Текущий пользователь (для подавления self-delivery-эхо). */
  currentUserId: string;
  chatId: string;
  messageId: string;
}

/**
 * Отправить автору вложения тост «получатель не сможет принять вложение»
 * по командной шине (директива владельца 2026-09-19). Fire-and-forget:
 * у шины свои ретраи; молча проглатываем ошибки — плашка получателя уже
 * показывает состояние.
 */
function sendDeliveryRefusedCommand(
  attachment: Attachment,
  ctx: PrefetchRefusalContext,
): void {
  if (ctx.senderId === ctx.currentUserId) return; // своё эхо мультидевайса
  const commandBus = getCommandBus();
  if (!commandBus) return;
  void commandBus
    .sendCommand('media.delivery_refused', {
      userId: ctx.senderId,
      chatId: ctx.chatId,
      messageId: ctx.messageId,
      reason: 'storage_full',
      fileName: attachment.fileName,
      size: attachment.size,
    }, { priority: 'low' })
    .catch((error: unknown) => {
      fileLogger.logError('media_refusal_command', error as Error, {
        attachmentId: attachment.id,
      });
    });
}

/**
 * Queue a background fetch+decrypt+cache for an incoming attachment.
 * Sequential on purpose (one media at a time — polite on mobile data);
 * never throws; a failed mediaId is not retried this session (a 404/410
 * from the relay is permanent for this device).
 *
 * Квота хранилища девайса (директива 2026-09-19): перед загрузкой
 * проверяем, поместится ли вложение. При отказе НЕ скачиваем (релей
 * продолжает держать блоб для ручного открытия), помечаем mediaId
 * отказанным и отправляем автору тост по командной шине.
 */
export function prefetchAttachmentMedia(
  attachment: Attachment,
  refusalContext?: PrefetchRefusalContext,
): void {
  if (!attachment.mediaId || prefetchFailed.has(attachment.mediaId)) return;
  if (prefetchRefused.has(attachment.mediaId)) return;
  if (attachment.data) return; // inline payload — the relay is not involved
  const mediaId = attachment.mediaId;

  prefetchChain = prefetchChain
    .then(async () => {
      if (prefetchFailed.has(mediaId) || prefetchRefused.has(mediaId)) return;
      try {
        if (!(await canAcceptAttachment(attachment.size))) {
          prefetchRefused.add(mediaId);
          void refreshDeviceStorageUsage();
          if (refusalContext) {
            sendDeliveryRefusedCommand(attachment, refusalContext);
          }
          fileLogger.logError(
            'media_prefetch_refused',
            new MediaStorageFullError(attachment.size, 0),
            { attachmentId: attachment.id },
          );
          return;
        }
        reserveAttachmentBytes(attachment.size);
        try {
          await resolveAttachmentData(attachment);
        } finally {
          releaseAttachmentReservation(attachment.size);
        }
      } catch (error) {
        prefetchFailed.add(mediaId);
        fileLogger.logError('media_prefetch', error as Error, { attachmentId: attachment.id });
      }
    })
    .catch(() => {
      // the chain must never reject
    });
}

// ==================== Resolution ====================

function decodeInlineData(attachment: Attachment): Uint8Array | null {
  if (!attachment.data) return null;
  try {
    return base64ToBytes(attachment.data);
  } catch (error) {
    fileLogger.logError('media_inline_decode', error as Error, { attachmentId: attachment.id });
    return null;
  }
}

async function fetchAndDecryptStreamed(attachment: Attachment): Promise<Uint8Array> {
  if (!attachment.mediaId) {
    throw new Error('Attachment has no inline data and no mediaId');
  }

  const ciphertext = await downloadMedia(attachment.mediaId);
  if (!attachment.mediaKey || !attachment.mediaIv) {
    throw new Error('Attachment is missing its media key material');
  }
  const plaintext = await decryptMediaBlob(ciphertext, {
    key: attachment.mediaKey,
    iv: attachment.mediaIv,
  });

  // Persist for dedup. Квота хранилища девайса: ручное открытие при
  // полном хранилище всё равно показывает медиа (в памяти), просто не
  // сохраняет его — плашка получателя уже объясняет состояние.
  // MediaStorageFullError покрывает и нашу квоту, и браузерный
  // QuotaExceeded (∞-режим, красная плашка ставится внутри моста).
  if (attachment.contentHash) {
    try {
      await storeAttachmentWithinQuota(attachment.contentHash, plaintext);
    } catch (error) {
      if (error instanceof MediaStorageFullError) {
        // ожидаемо: хранилище заполнено, plaintext остаётся в памяти
      } else {
        // прочие cache write failures — non-critical, как и раньше
      }
    }
  }

  return plaintext;
}

/**
 * Resolve the bytes of an attachment through the three sources. Never
 * throws for the inline path; streamed failures propagate as rejections
 * (the UI shows an error state for that attachment).
 */
export async function resolveAttachmentData(attachment: Attachment): Promise<Uint8Array | null> {
  // 1. Inline base64 from the decrypted message.
  const inline = decodeInlineData(attachment);
  if (inline) return inline;

  // 2. Own-session local cache (free, in-memory) — the sender's echo.
  if (attachment.mediaId) {
    const local = localPlaintextCache.get(attachment.mediaId);
    if (local) {
      return new Uint8Array(await local.arrayBuffer());
    }
  }

  // 3. IDB cache (dedup by contentHash — shared with the classic path).
  if (attachment.contentHash) {
    try {
      const cached = await getAttachment(attachment.contentHash);
      if (cached) {
        fileLogger.logCacheHit(attachment.contentHash, cached.length);
        return cached;
      }
    } catch {
      // cache read failure — fall through to download
    }
  }

  // 4. Streamed media: download + decrypt.
  if (attachment.mediaId) {
    const existing = inFlight.get(attachment.mediaId);
    if (existing) return existing;

    const task = fetchAndDecryptStreamed(attachment).finally(() => {
      inFlight.delete(attachment.mediaId as string);
    });
    inFlight.set(attachment.mediaId, task);
    return task;
  }

  return null;
}

// ==================== React hook (object-URL lifecycle) ====================

export interface MediaUrlState {
  url: string | null;
  isLoading: boolean;
  error: string | null;
}

/**
 * React glue for renderers: resolves attachment bytes (all three sources)
 * and exposes a blob:/data: URL, revoking object URLs on cleanup. Inline
 * data resolves synchronously-equivalent (first microtask) so the classic
 * path renders exactly as before.
 */
export function useMediaUrl(attachment: Attachment | null): MediaUrlState {
  const [state, setState] = useState<MediaUrlState>({ url: null, isLoading: true, error: null });
  const objectUrlRef = useRef<string | null>(null);

  // Primitive identity for the effect — avoids re-resolving when a parent
  // re-creates the attachment object (reaction/status updates).
  const id = attachment?.id;
  const mediaId = attachment?.mediaId;
  const data = attachment?.data;
  const mimeType = attachment?.mimeType;
  const fileName = attachment?.fileName;

  const releaseObjectUrl = useCallback(() => {
    if (objectUrlRef.current) {
      URL.revokeObjectURL(objectUrlRef.current);
      objectUrlRef.current = null;
    }
  }, []);

  useEffect(() => {
    let cancelled = false;

    if (!id) {
      setState({ url: null, isLoading: false, error: null });
      return;
    }

    setState({ url: null, isLoading: true, error: null });

    void (async () => {
      try {
        if (!attachment) return;
        const resolved = await resolveAttachmentData(attachment);
        if (cancelled) return;

        if (!resolved) {
          setState({ url: null, isLoading: false, error: t('attachments.noData') });
          return;
        }

        releaseObjectUrl();
        const url = data
          ? `data:${mimeType};base64,${data}`
          : URL.createObjectURL(
              new Blob([resolved.buffer.slice(resolved.byteOffset, resolved.byteOffset + resolved.byteLength) as ArrayBuffer], mimeType !== undefined ? { type: mimeType } : {})
            );
        if (url.startsWith('blob:')) {
          objectUrlRef.current = url;
        }
        fileLogger.logDisplayRendered(id, attachment.type, fileName ?? 'unknown', resolved.length);
        if (!cancelled) {
          setState({ url, isLoading: false, error: null });
        }
      } catch (error) {
        if (cancelled) return;
        const status = error instanceof MediaError ? error.status : undefined;
        const message =
          status === 404 || status === 410
            ? t('attachments.expired')
            : error instanceof Error
              ? error.message
              : t('attachments.loadFailed');
        fileLogger.logError('media_resolve', error as Error, { attachmentId: id });
        setState({ url: null, isLoading: false, error: message });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [attachment, id, mediaId, data, mimeType, fileName, releaseObjectUrl]);

  useEffect(() => releaseObjectUrl, [releaseObjectUrl]);

  return state;
}

/** Test-only: wipe caches between suites. */
export function resetMediaResolverForTests(): void {
  localPlaintextCache.clear();
  inFlight.clear();
  prefetchFailed.clear();
  prefetchRefused.clear();
  prefetchChain = Promise.resolve();
}
