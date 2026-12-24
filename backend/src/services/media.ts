/**
 * Media Object Service — E2EE attachment RELAY channel
 * (security-audit recommendation P1-2, Task 16 report §5.3/§7).
 *
 * Attachments used to travel as base64 inside the Signal-encrypted JSON
 * envelope: a legit 100 MB file became a ~140 MB WS frame and a JSON.parse
 * amplitude of 2-3x that. This service moves the (client-side AES-256-GCM
 * encrypted, opaque to the server) blob out of band:
 *
 *   1. Client encrypts the file with a random AES-GCM key.
 *   2. Client streams the ciphertext to POST /api/media (binary body).
 *   3. Client sends the Signal-encrypted message whose JSON references the
 *      media by `mediaId`; the AES key + IV live INSIDE that ciphertext.
 *   4. Server links media → chat on first reference; participants of that
 *      chat (and the owner) may stream the blob back via GET /api/media/:id.
 *
 * The server never sees plaintext or keys. Blob integrity is verified with
 * SHA-256 computed while streaming. Access control is owner-or-chat-
 * participant; ids are unguessable cuids.
 *
 * RELAY SEMANTICS (owner directive 2026-09-19): the server is NOT permanent
 * storage. A blob lives on disk only until
 *   a) every ACTIVE device of every current chat participant has fetched it
 *      (tracked per device in media_deliveries; the JWT deviceId claim
 *      identifies the fetcher) — then the row and the file are deleted; or
 *   b) the TTL sweeps it: linked media expire after MEDIA_TTL_DAYS (default
 *      30, Signal-style), never-sent (unlinked) media after
 *      MEDIA_UNLINKED_TTL_HOURS (default 24).
 * Long-term storage is the DEVICES' job: clients background-prefetch every
 * received media into their IndexedDB attachment cache (LRU, own quota).
 *
 * Storage: flat files under `${MEDIA_STORAGE_PATH}` (default
 * `uploads/media`), one file per object, named by an internal random
 * `storageKey` that is never exposed through the API.
 */

import { createHash, randomBytes } from 'crypto';
import { createReadStream, createWriteStream } from 'fs';
import { mkdir, rename, rm, stat } from 'fs/promises';
import { join } from 'path';
import type { Readable } from 'stream';

import { prisma } from '../prisma/client.js';
import { config } from '../config/index.js';
import { checkFileRateLimit } from '../middleware/message-validation.js';
import { checkQuotaBeforeSend } from './storage-quota.js';

// ==================== Configuration ====================

/** Hard cap for a single streamed media object — matches the app-level
 *  message payload cap (FILE_RATE_LIMITS.maxPayloadSize, 100 MB). */
export const MEDIA_MAX_SIZE = config.fileRateLimits.maxPayloadSize;

/** Declared vs actual size tolerance — mirrors the WS message-validation
 *  policy (10%): stream aborts past `declared * 1.1` or the hard cap. */
const SIZE_TOLERANCE = 0.1;

/** Root directory for blob storage (docker mounts a volume here).
 *  Shared with the TTL sweeper in services/media-relay.ts. */
export const MEDIA_ROOT = process.env['MEDIA_STORAGE_PATH'] || join(config.upload.uploadPath, 'media');

// ==================== Errors ====================

export class MediaError extends Error {
  public readonly statusCode: number;
  public readonly code: string;

  constructor(message: string, code: string, statusCode: number) {
    super(message);
    this.name = 'MediaError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

// ==================== Helpers ====================

export function mediaFilePath(storageKey: string): string {
  // storageKey is server-generated hex — reject anything else before it
  // touches path joins (defense against a corrupted DB row).
  if (!/^[0-9a-f]{32}$/.test(storageKey)) {
    throw new MediaError('Invalid storage key', 'MEDIA_STORAGE_KEY_INVALID', 500);
  }
  return join(MEDIA_ROOT, `${storageKey}.blob`);
}

// ==================== Upload ====================

export interface StreamUploadResult {
  mediaId: string;
  size: number;
  sha256: string;
}

/**
 * Stream an incoming HTTP body straight to disk with flat memory usage.
 *
 * Enforces, in order:
 *   - file rate limits (10 uploads/min, 500 MB/h — the same Redis counters
 *     the WS file-message path uses, keyed by user, reserved by the
 *     declared size);
 *   - storage quota (pending messages + owned media ≤ 1 GB);
 *   - the 100 MB per-object cap and the declared-size tolerance WHILE
 *     STREAMING (abort + unlink on overflow — oversized bodies never
 *     buffer in memory);
 *   - SHA-256 integrity when the client declares `x-media-sha256`.
 *
 * @param source  raw request stream (Fastify passes it through untouched
 *                for `application/octet-stream`)
 */
export async function streamUploadMedia(
  userId: string,
  source: Readable,
  options: { declaredSize: number; declaredSha256?: string | undefined; mimeType?: string | undefined }
): Promise<StreamUploadResult> {
  const { declaredSize, declaredSha256, mimeType } = options;

  if (!Number.isFinite(declaredSize) || declaredSize <= 0) {
    throw new MediaError('Invalid declared media size', 'MEDIA_SIZE_INVALID', 400);
  }
  if (declaredSize > MEDIA_MAX_SIZE) {
    throw new MediaError(
      `Media object too large: ${declaredSize} bytes exceeds ${MEDIA_MAX_SIZE}`,
      'MEDIA_TOO_LARGE',
      413,
    );
  }

  // Rate limit BEFORE we touch the disk (10 objects / 500 MB per hour,
  // reserved at the declared size).
  const rateLimit = await checkFileRateLimit(userId, declaredSize);
  if (!rateLimit.allowed) {
    throw new MediaError(
      rateLimit.reason === 'RATE_LIMIT_MESSAGES'
        ? 'Too many media uploads per minute'
        : 'Hourly media byte budget exceeded',
      'MEDIA_RATE_LIMIT',
      429,
    );
  }

  // Quota: pending messages + owned media + this object ≤ 1 GB.
  const quota = await checkQuotaBeforeSend(userId, declaredSize);
  if (!quota.allowed) {
    throw new MediaError('Storage quota exceeded', 'STORAGE_QUOTA_EXCEEDED', 413);
  }

  await mkdir(MEDIA_ROOT, { recursive: true });

  const storageKey = randomBytes(16).toString('hex');
  const tmpPath = join(MEDIA_ROOT, `${storageKey}.tmp`);
  const hash = createHash('sha256');
  const hardCap = Math.min(MEDIA_MAX_SIZE, Math.ceil(declaredSize * (1 + SIZE_TOLERANCE)));

  let size = 0;
  const out = createWriteStream(tmpPath);

  try {
    const sourceIter = source[Symbol.asyncIterator]();
    for (;;) {
      const { value, done } = await sourceIter.next();
      if (done) break;
      const chunk = value as Buffer;
      size += chunk.length;
      if (size > hardCap) {
        throw new MediaError(
          'Media object exceeds its declared size or the hard cap',
          'MEDIA_TOO_LARGE',
          413,
        );
      }
      hash.update(chunk);
      if (!out.write(chunk)) {
        await new Promise<void>((resolve) => {
          out.once('drain', () => resolve());
        });
      }
    }
    out.end();
    await new Promise<void>((resolve, reject) => {
      out.on('finish', () => resolve());
      out.on('error', reject);
    });

    if (size === 0) {
      throw new MediaError('Empty media object', 'MEDIA_EMPTY', 400);
    }

    const sha256 = hash.digest('hex');
    if (declaredSha256 && declaredSha256.toLowerCase() !== sha256) {
      throw new MediaError('SHA-256 mismatch', 'MEDIA_HASH_MISMATCH', 422);
    }

    await rename(tmpPath, mediaFilePath(storageKey));

    const row = await prisma.mediaObject.create({
      data: { ownerId: userId, size, sha256, mimeType: mimeType ?? null, storageKey },
      select: { id: true, size: true, sha256: true },
    });

    return { mediaId: row.id, size: row.size, sha256: row.sha256 };
  } catch (error) {
    out.destroy();
    await rm(tmpPath, { force: true });
    if (error instanceof MediaError) throw error;
    throw new MediaError('Failed to store media object', 'MEDIA_STORE_FAILED', 500);
  }
}

// ==================== Download ====================

export interface MediaDownload {
  mediaId: string;
  size: number;
  sha256: string;
  mimeType: string | null;
  stream: Readable;
}

/**
 * Resolve a media object for download and verify access.
 *
 * Access control (IDOR-safe): the requester must either own the object or
 * be a participant of the chat it is linked to. The link is established
 * once — by the uploader — when the first message referencing the media
 * passes through a WS handler (see linkMediaToChat). Unguessable cuid ids
 * make probing infeasible; a non-participant declaring someone else's
 * mediaId in their own message cannot re-link an already-linked object.
 */
export async function openMediaDownload(
  mediaId: string,
  userId: string
): Promise<MediaDownload> {
  const row = await prisma.mediaObject.findUnique({
    where: { id: mediaId },
    select: {
      id: true,
      ownerId: true,
      chatId: true,
      size: true,
      sha256: true,
      mimeType: true,
      storageKey: true,
    },
  });
  if (!row) {
    throw new MediaError('Media object not found', 'MEDIA_NOT_FOUND', 404);
  }

  if (row.ownerId !== userId) {
    // Unlinked media is owner-only; linked media is chat-participant-wide.
    let allowed = false;
    if (row.chatId !== null) {
      const participant = await prisma.chatUser.findUnique({
        where: { chatId_userId: { chatId: row.chatId, userId } },
        select: { userId: true },
      });
      allowed = participant !== null;
    }
    if (!allowed) {
      throw new MediaError('Not authorized for this media object', 'MEDIA_FORBIDDEN', 403);
    }
  }

  let fileSize: number;
  try {
    const fileStat = await stat(mediaFilePath(row.storageKey));
    fileSize = fileStat.size;
  } catch {
    throw new MediaError('Media content is no longer available', 'MEDIA_GONE', 410);
  }

  return {
    mediaId: row.id,
    size: fileSize,
    sha256: row.sha256,
    mimeType: row.mimeType,
    stream: createReadStream(mediaFilePath(row.storageKey)),
  };
}

// ==================== Linking ====================

/**
 * Bind media objects to a chat (called from WS message handlers when the
 * outer envelope declares attachments with mediaIds). First-wins and
 * owner-only: `chatId IS NULL AND ownerId = sender` — a participant cannot
 * hijack access to someone else's media by mentioning its id in their own
 * message, and an object already linked to another chat is left untouched.
 */
export async function linkMediaToChat(
  mediaIds: string[],
  chatId: string,
  senderUserId: string
): Promise<number> {
  const ids = [...new Set(mediaIds.filter((id) => typeof id === 'string' && id.length > 0))];
  if (ids.length === 0) return 0;

  const result = await prisma.mediaObject.updateMany({
    where: { id: { in: ids }, chatId: null, ownerId: senderUserId },
    data: { chatId },
  });
  return result.count;
}

// ==================== Deletion ====================

/** Remove a media row + its file. Row first, then file — a missing file on
 *  download degrades to 410 instead of leaking access after deletion.
 *  Shared with the relay (delivery-complete drop, TTL sweep). */
export async function removeMediaObject(row: { id: string; storageKey: string }): Promise<void> {
  try {
    await prisma.mediaObject.delete({ where: { id: row.id } });
  } catch (error) {
    // P2025: already deleted by a concurrent download/completion check.
    if ((error as { code?: string }).code !== 'P2025') throw error;
  }
  await rm(mediaFilePath(row.storageKey), { force: true });
}

// deleteMedia (REST DELETE /media/:mediaId) удалена (#63): вызовов из
// UI не было; удаление блобов — delivery-трекинг + TTL-свип релея.

// ==================== Storage bootstrap ====================

/** Ensure the storage root exists at boot (idempotent). */
export async function ensureMediaStorage(): Promise<void> {
  await mkdir(MEDIA_ROOT, { recursive: true });
}
