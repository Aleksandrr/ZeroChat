/**
 * Chat export integration tests (#62): IDB messages + resolved attachments
 * → ZIP archive with manifest.json / messages.json / media/ / index.html.
 *
 * Both IO dependencies are mocked (vi.mock): the decrypted message log
 * (getChatMessages) and the attachment resolver (resolveAttachmentData) —
 * this test asserts the ARCHIVE SHAPE, not the storage layer.
 */
import { beforeEach,describe, expect, it, vi } from 'vitest';

import type { StoredMessage } from '@/lib/messages/db-types';

const FAKE_MESSAGES: StoredMessage[] = [
  {
    id: 'msg-1',
    chatId: 'chat-1',
    senderId: 'user-a',
    senderUsername: 'alice',
    senderDeviceId: 1,
    content: 'привет, вот фото',
    timestamp: 1_700_000_000_000,
    createdAt: 1_700_000_000_000,
    messageType: 1,
    isOutgoing: false,
    status: 'read',
    attachments: [{
      id: 'att-1',
      type: 'image',
      fileName: 'photo cat..jpg',
      size: 11,
      mimeType: 'image/jpeg',
      contentHash: 'hash-1',
    }],
  },
  {
    id: 'msg-2',
    chatId: 'chat-1',
    senderId: 'user-b',
    senderUsername: 'bob',
    senderDeviceId: 1,
    content: 'а эта не скачалась',
    timestamp: 1_700_000_001_000,
    createdAt: 1_700_000_001_000,
    messageType: 1,
    isOutgoing: false,
    status: 'delivered',
    attachments: [{
      id: 'att-2',
      type: 'file',
      fileName: 'gone.zip',
      size: 5,
      mimeType: 'application/zip',
      contentHash: 'hash-2',
      mediaId: 'media-gone', // relay TTL expired → resolver throws
    }],
  },
];

vi.mock('@/lib/messages/db-messages-query', () => ({
  getChatMessages: vi.fn().mockResolvedValue(FAKE_MESSAGES),
}));

vi.mock('@/lib/media/media-resolver', () => ({
  resolveAttachmentData: vi.fn(async (attachment: { id: string }) => {
    if (attachment.id === 'att-2') {
      throw new Error('410 Gone');
    }
    return new TextEncoder().encode('PNGDATA-BYTES');
  }),
}));

// i18n: t() возвращает ключ (маппинга не нужно — тест проверяет структуру,
// а не переводы; главное — чтобы в HTML вшились строки словаря).
vi.mock('@/i18n', () => ({
  t: vi.fn((key: string) => key),
}));

const { exportChatToZip } = await import('../chat-export');

/** Minimal reader: walks local headers, returns path→content. */
async function readZipEntries(blob: Blob): Promise<Map<string, Uint8Array>> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const view = new DataView(bytes.buffer);
  const entries = new Map<string, Uint8Array>();

  let offset = 0;
  while (view.getUint32(offset, true) === 0x04034b50) {
    const method = view.getUint16(offset + 8, true);
    const compressedSize = view.getUint32(offset + 18, true);
    const nameLen = view.getUint16(offset + 26, true);
    const name = new TextDecoder().decode(bytes.slice(offset + 30, offset + 30 + nameLen));
    const dataStart = offset + 30 + nameLen;
    let data = bytes.slice(dataStart, dataStart + compressedSize);
    if (method === 8) {
      data = new Uint8Array(
        await new Response(
          new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw')),
        ).arrayBuffer(),
      );
    }
    entries.set(name, data);
    offset = dataStart + compressedSize;
  }
  return entries;
}

describe('exportChatToZip', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('builds manifest + messages + media + viewer html', async () => {
    const chat = {
      id: 'chat-1',
      name: 'Тестовый чат',
      type: 'private' as const,
      isGroup: false,
      description: undefined,
      avatar: undefined,
      isSystem: false,
      participants: [
        { id: 'user-a', username: 'alice', displayName: 'Алиса' },
        { id: 'user-b', username: 'bob' },
      ],
    };

    const result = await exportChatToZip(chat as never);

    expect(result.messageCount).toBe(2);
    expect(result.mediaCount).toBe(1);
    expect(result.skippedMedia).toEqual(['gone.zip']);
    expect(result.fileName).toMatch(/^chat-export-Тестовый чат-\d{4}-\d{2}-\d{2}\.zip$/);
    expect(result.blob.type).toBe('application/zip');

    const entries = await readZipEntries(result.blob);
    expect([...entries.keys()].sort()).toEqual([
      'index.html',
      'manifest.json',
      'media/msg-1/photo cat..jpg',
      'messages.json',
    ]);

    // manifest.json — metadata + counters.
    const manifest = JSON.parse(new TextDecoder().decode(entries.get('manifest.json') ?? new Uint8Array()));
    expect(manifest.format).toBe('zerochat-chat-export');
    expect(manifest.chat.name).toBe('Тестовый чат');
    expect(manifest.counters).toEqual({ messages: 2, mediaFiles: 1, skippedMedia: 1 });

    // messages.json — decrypted log, attachment paths wired, no inline data.
    const messages = JSON.parse(new TextDecoder().decode(entries.get('messages.json') ?? new Uint8Array()));
    expect(messages).toHaveLength(2);
    expect(messages[0].content).toBe('привет, вот фото');
    expect(messages[0].attachments[0].path).toBe('media/msg-1/photo cat..jpg');
    expect(messages[1].attachments[0].path).toBeNull(); // skipped, not fatal
    expect(JSON.stringify(messages)).not.toContain('PNGDATA'); // no blobs inline

    // media file content round-trips.
    expect(new TextDecoder().decode(entries.get('media/msg-1/photo cat..jpg') ?? new Uint8Array()))
      .toBe('PNGDATA-BYTES');

    // index.html — self-contained viewer, strings localized via t().
    const html = new TextDecoder().decode(entries.get('index.html') ?? new Uint8Array());
    expect(html).toContain('<!DOCTYPE html>');
    expect(html).toContain('привет, вот фото');        // messages embedded inline
    expect(html).toContain('media/msg-1/photo cat..jpg'); // relative media link
    expect(html).toContain('chat.export.viewer.missing'); // skipped-attachment placeholder (t() → key)
    expect(html).toContain('chat.export.viewer.search');  // search placeholder localized
  });
});
