/**
 * Client-side chat export (directive 2026-09-24, iteration #62).
 *
 * In an E2EE architecture the server never sees message plaintext, so a
 * server-side export is impossible by construction — the old
 * `system.export_chat` command returned a URL to a route that never
 * existed. This module builds the export entirely on the client, from the
 * device's own decrypted IndexedDB copy:
 *
 *   chat-export-<name>-<date>.zip
 *   ├── manifest.json     — chat metadata, participants, counters
 *   ├── messages.json     — full message log (decrypted, no inline blobs)
 *   ├── media/
 *   │   └── <messageId>/<fileName>   — resolved attachments
 *   └── index.html        — self-contained viewer (inline data + CSS)
 *
 * Attachment bytes come from the shared media resolver (inline base64 →
 * IDB dedup cache → relay download + AES-GCM decrypt), so a streamed
 * attachment is fetched from the relay on demand — the export should run
 * while online. Unresolvable attachments are skipped with a manifest
 * note, never fatal.
 *
 * The module is imported lazily (dynamic `import()`) from ChatHeader so
 * none of this code lands in the initial bundle (204 KB budget).
 */

import { t } from '@/i18n';
import { resolveAttachmentData } from '@/lib/media/media-resolver';
import { getChatMessages } from '@/lib/messages/db-messages-query';
import type { StoredMessage } from '@/lib/messages/db-types';
import type { Attachment, Chat } from '@/types';

import { buildViewerHtml } from './export-html';
import type { ChatExportManifest, ExportMessageView } from './export-types';
import { textToBytes, ZipWriter } from './zip-writer';

// ==================== Public API ====================

export interface ChatExportResult {
  blob: Blob;
  fileName: string;
  messageCount: number;
  mediaCount: number;
  skippedMedia: string[];
}

export async function exportChatToZip(chat: Chat): Promise<ChatExportResult> {
  const messages = await getChatMessages(chat.id);

  const zip = new ZipWriter();
  const skippedMedia: string[] = [];
  let mediaCount = 0;

  // ---- media/ folder -------------------------------------------------
   // Stable per-message subfolder keeps files unique even when several
   // messages carry attachments with identical names.
  const mediaIndex: Record<string, { path: string; type: string; fileName: string; mimeType: string; size: number }> = {};
  for (const message of messages) {
    for (const [i, attachment] of (message.attachments ?? []).entries()) {
      try {
        const bytes = await resolveAttachmentData(attachment as Attachment);
        if (!bytes || bytes.length === 0) {
          throw new Error('attachment bytes unavailable');
        }
        const safeName = sanitizeFileName(attachment.fileName || `file-${i + 1}`);
        const dir = sanitizeFileName(message.id);
        const path = `media/${dir}/${safeName}`;
        zip.add({ path, data: bytes });
        mediaIndex[attachment.id] = {
          path,
          type: attachment.type,
          fileName: attachment.fileName,
          mimeType: attachment.mimeType,
          size: bytes.length,
        };
        mediaCount++;
      } catch {
        // Never fatal: note it and move on (relay TTL may have expired).
        skippedMedia.push(attachment.fileName || attachment.id);
      }
    }
  }

  // ---- messages.json (decrypted log, blobs stripped) -----------------
  const exportMessages: ExportMessageView[] = messages.map((m) => toExportMessage(m, mediaIndex));
  zip.add({
    path: 'messages.json',
    data: textToBytes(JSON.stringify(exportMessages, null, 2)),
  });

  // ---- manifest.json ---------------------------------------------------
  const manifest: ChatExportManifest = {
    format: 'zerochat-chat-export',
    version: 1,
    generatedAt: new Date().toISOString(),
    chat: {
      id: chat.id,
      name: chat.name ?? '',
      type: chat.type,
      isGroup: chat.isGroup ?? false,
      description: chat.description ?? null,
      participants: chat.participants.map((p) => ({
        id: p.id,
        username: p.username,
        displayName: p.displayName ?? null,
      })),
    },
    counters: {
      messages: messages.length,
      mediaFiles: mediaCount,
      skippedMedia: skippedMedia.length,
    },
  };
  zip.add({
    path: 'manifest.json',
    data: textToBytes(JSON.stringify(manifest, null, 2)),
  });

  // ---- index.html (viewer) --------------------------------------------
  zip.add({
    path: 'index.html',
    // Строки просмотрщика локализуются языком экспортирующего пользователя
    // (RULES.md §6.4): словарь вшивается в страницу при генерации.
    data: textToBytes(buildViewerHtml(manifest, exportMessages, {
      search: t('chat.export.viewer.search'),
      messages: t('chat.export.viewer.messages'),
      attachments: t('chat.export.viewer.attachments'),
      skipped: t('chat.export.viewer.skipped'),
      edited: t('chat.export.viewer.edited'),
      replyTo: t('chat.export.viewer.replyTo'),
      missing: t('chat.export.viewer.missing'),
      file: t('chat.export.viewer.file'),
      generated: t('chat.export.viewer.generated'),
    })),
  });

  const blob = await zip.toBlob();
  return {
    blob,
    fileName: `chat-export-${sanitizeFileName(chat.name || chat.id)}-${toISOStringDate()}.zip`,
    messageCount: messages.length,
    mediaCount,
    skippedMedia,
  };
}

// ==================== Message projection ====================

function toExportMessage(
  m: StoredMessage,
  mediaIndex: Record<string, { path: string; type: string; fileName: string; mimeType: string; size: number }>,
): ExportMessageView {
  return {
    id: m.id,
    senderId: m.senderId,
    senderName: m.senderUsername ?? m.senderId,
    timestamp: m.timestamp,
    time: new Date(m.timestamp).toISOString(),
    content: m.content,
    type: m.type,
    status: m.status,
    isEdited: m.isEdited ?? false,
    isPinned: m.isPinned ?? false,
    replyTo: m.replyTo,
    attachments: (m.attachments ?? []).map((a) => ({
      id: a.id,
      type: a.type,
      fileName: a.fileName,
      mimeType: a.mimeType,
      path: mediaIndex[a.id]?.path ?? null,
    })),
  };
}

// ==================== Helpers ====================

/** Filesystem-safe name: strips separators, traversal and control chars. */
function sanitizeFileName(name: string): string {
  const cleaned = name
    .replace(/[/\\]/g, '_')
    .replace(/[^a-zA-Z0-9а-яА-ЯёЁ._ -]/g, '')
    .replace(/^\.+/, '')
    .trim();
  return cleaned || 'unnamed';
}

function toISOStringDate(): string {
  return new Date().toISOString().slice(0, 10);
}
