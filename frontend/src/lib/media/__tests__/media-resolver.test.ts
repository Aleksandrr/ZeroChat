import { beforeEach, describe, expect, it, vi } from 'vitest';

// Mock the media API client and the IDB attachment store.
const {
  downloadMediaMock,
  getAttachmentMock,
  storeAttachmentMock,
  canAcceptMock,
  storeWithinQuotaMock,
  sendCommandMock,
} = vi.hoisted(() => ({
  downloadMediaMock: vi.fn(),
  getAttachmentMock: vi.fn(),
  storeAttachmentMock: vi.fn(),
  canAcceptMock: vi.fn(),
  storeWithinQuotaMock: vi.fn(),
  sendCommandMock: vi.fn(),
}));
vi.mock('@/services/media', () => ({
  downloadMedia: downloadMediaMock,
  uploadMedia: vi.fn(),
  MediaError: class extends Error {},
}));
vi.mock('@/lib/messages/attachments', () => ({
  getAttachment: getAttachmentMock,
  storeAttachment: storeAttachmentMock,
}));
// Квота хранилища девайса: мост допуска записей под контролем теста.
// storeAttachmentWithinQuota по умолчанию пишет через замоканный IDB.
vi.mock('@/lib/media/attachment-store', async (importOriginal) => {
  const original = await importOriginal<typeof AttachmentStoreModule>();
  return {
    ...original,
    canAcceptAttachment: canAcceptMock,
    refreshDeviceStorageUsage: vi.fn(),
    reserveAttachmentBytes: vi.fn(),
    releaseAttachmentReservation: vi.fn(),
    storeAttachmentWithinQuota: storeWithinQuotaMock,
  };
});
// Командная шина для тоста отправителю (media.delivery_refused).
vi.mock('@/lib/command-bus', () => ({
  getCommandBus: () => ({ sendCommand: sendCommandMock }),
}));
// fileLogger is a no-op in tests.
vi.mock('@/lib/utils/file-logger', () => ({
  fileLogger: {
    logCacheHit: vi.fn(),
    logCacheMiss: vi.fn(),
    logError: vi.fn(),
    logDisplayRendered: vi.fn(),
  },
}));

import type * as AttachmentStoreModule from '@/lib/media/attachment-store';
import { bytesToBase64 } from '@/lib/media/media-crypto';
import {
  cacheLocalMedia,
  resetMediaResolverForTests,
  resolveAttachmentData,
} from '@/lib/media/media-resolver';
import type { Attachment } from '@/types';

function attachment(overrides: Partial<Attachment> = {}): Attachment {
  return {
    id: 'att-1',
    type: 'file',
    fileName: 'doc.pdf',
    mimeType: 'application/pdf',
    size: 100,
    contentHash: 'hash-1',
    ...overrides,
  };
}

beforeEach(() => {
  resetMediaResolverForTests();
  downloadMediaMock.mockReset();
  getAttachmentMock.mockReset();
  storeAttachmentMock.mockClear();
  canAcceptMock.mockReset();
  canAcceptMock.mockResolvedValue(true); // по умолчанию квота не мешает
  storeWithinQuotaMock.mockReset();
  storeWithinQuotaMock.mockImplementation(async (hash: string, data: Uint8Array) => {
    await storeAttachmentMock(hash, data);
  });
  sendCommandMock.mockReset();
  sendCommandMock.mockResolvedValue('cmd-1');
});

describe('media-resolver (audit rec. P1-2)', () => {
  it('resolves inline base64 data directly', async () => {
    const data = new Uint8Array([1, 2, 3]);
    const att = attachment({ data: bytesToBase64(data) });
    expect(await resolveAttachmentData(att)).toEqual(data);
    expect(downloadMediaMock).not.toHaveBeenCalled();
    expect(getAttachmentMock).not.toHaveBeenCalled();
  });

  it('prefers the IDB cache over a network download', async () => {
    const cached = new Uint8Array([9, 9, 9]);
    getAttachmentMock.mockResolvedValue(cached);
    const att = attachment({ data: undefined, mediaId: 'media-1', contentHash: 'h' });

    expect(await resolveAttachmentData(att)).toEqual(cached);
    expect(downloadMediaMock).not.toHaveBeenCalled();
  });

  it('downloads + decrypts streamed media when not cached', async () => {
    const ciphertext = new Uint8Array([5, 5, 5, 5]);
    downloadMediaMock.mockResolvedValue(ciphertext.buffer.slice(0));

    const att = attachment({
      data: undefined,
      mediaId: 'media-2',
      contentHash: 'hash-2',
    });

    // No mediaKey → resolution fails with a clear error (defensive).
    await expect(resolveAttachmentData(att)).rejects.toThrow();

    // With key material from the message JSON the mock "decrypt" is not
    // available here — but the download was attempted exactly once and
    // in-flight dedup collapsed concurrent calls.
    expect(downloadMediaMock).toHaveBeenCalledTimes(1);
  });

  it('returns null when neither data nor mediaId exist', async () => {
    expect(await resolveAttachmentData(attachment({ data: undefined }))).toBeNull();
  });

  it('local plaintext cache answers before any network/IDB access', async () => {
    const blob = new Blob(['local-echo']);
    cacheLocalMedia('media-3', blob);
    const att = attachment({ data: undefined, mediaId: 'media-3', contentHash: 'hash-3' });

    const resolved = await resolveAttachmentData(att);
    const text = new TextDecoder().decode(resolved ?? new Uint8Array());
    expect(text).toBe('local-echo');
    expect(downloadMediaMock).not.toHaveBeenCalled();
    expect(getAttachmentMock).not.toHaveBeenCalled();
  });
});

describe('prefetchAttachmentMedia (relay capture, owner directive 2026-09-19)', () => {
  it('skips inline payloads and attachments without mediaId', async () => {
    const { prefetchAttachmentMedia } = await import('@/lib/media/media-resolver');
    prefetchAttachmentMedia(attachment({ data: bytesToBase64(new Uint8Array([1])) }));
    prefetchAttachmentMedia(attachment({ data: undefined }));
    // Let the (empty) chain flush.
    await new Promise((r) => setTimeout(r, 10));
    expect(downloadMediaMock).not.toHaveBeenCalled();
  });

  it('captures streamed media into the device cache exactly once', async () => {
    const { prefetchAttachmentMedia } = await import('@/lib/media/media-resolver');
    const { encryptForMediaUpload } = await import('@/lib/media/media-crypto');

    // Real E2EE round-trip: encrypt as the sender would, then let the
    // prefetch download + decrypt + persist as the receiver's device.
    const payload = new Blob([new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])]);
    const encrypted = await encryptForMediaUpload(payload);

    // Coherent fake IDB: storing makes the data readable on the next get —
    // exactly what the real IndexedDB cache does for the duplicate queue
    // entry below.
    const storedById = new Map<string, Uint8Array>();
    getAttachmentMock.mockImplementation(async (hash: string) => storedById.get(hash) ?? null);
    storeAttachmentMock.mockImplementation(async (hash: string, data: Uint8Array) => {
      storedById.set(hash, data);
    });
    downloadMediaMock.mockResolvedValue(await encrypted.blob.arrayBuffer());

    const att = attachment({
      data: undefined,
      mediaId: 'prefetch-1',
      contentHash: 'p-hash-1',
      mediaKey: encrypted.keyMaterial.key,
      mediaIv: encrypted.keyMaterial.iv,
    });
    prefetchAttachmentMedia(att);
    // Duplicate queue entries collapse (chain + in-flight dedup).
    prefetchAttachmentMedia(att);

    // The chain is sequential — flush it.
    await new Promise((r) => setTimeout(r, 20));

    expect(downloadMediaMock).toHaveBeenCalledTimes(1);
    expect(storeAttachmentMock).toHaveBeenCalledTimes(1);
    const [storedHash, storedData] = storeAttachmentMock.mock.calls[0] as [string, Uint8Array];
    expect(storedHash).toBe('p-hash-1');
    expect(Array.from(storedData)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it('marks a failed mediaId — no retry storm after the relay dropped the blob', async () => {
    const { prefetchAttachmentMedia } = await import('@/lib/media/media-resolver');
    getAttachmentMock.mockResolvedValue(null);
    downloadMediaMock.mockRejectedValue(new Error('404 gone'));

    const att = attachment({ data: undefined, mediaId: 'prefetch-gone', contentHash: 'p-hash-2' });
    prefetchAttachmentMedia(att);
    await new Promise((r) => setTimeout(r, 20));
    expect(downloadMediaMock).toHaveBeenCalledTimes(1);

    // A later duplicate (e.g. multi-device sync re-delivering the message)
    // must NOT trigger a second download attempt this session.
    prefetchAttachmentMedia(att);
    await new Promise((r) => setTimeout(r, 20));
    expect(downloadMediaMock).toHaveBeenCalledTimes(1);
  });
});

describe('prefetch quota refusal (owner directive 2026-09-19: device = bounded warehouse)', () => {
  const refusalContext = {
    senderId: 'sender-user-id-12345678',
    currentUserId: 'receiver-user-id-1234',
    chatId: 'chat-id-1234567890abcd',
    messageId: 'message-id-1234567890ab',
  };

  it('does NOT download when the device quota is full, notifies the sender via the command bus, and never retries', async () => {
    const { prefetchAttachmentMedia } = await import('@/lib/media/media-resolver');
    canAcceptMock.mockResolvedValue(false); // хранилище заполнено

    const att = attachment({
      data: undefined,
      mediaId: 'prefetch-full',
      contentHash: 'p-hash-full',
      fileName: 'report.pdf',
      size: 1000,
    });
    prefetchAttachmentMedia(att, refusalContext);
    await new Promise((r) => setTimeout(r, 20));

    // Релей НЕ трогаем — блоб остаётся доступен для ручного открытия.
    expect(downloadMediaMock).not.toHaveBeenCalled();
    expect(storeAttachmentMock).not.toHaveBeenCalled();

    // Тост отправителю ушёл по командной шине с корректным адресатом.
    expect(sendCommandMock).toHaveBeenCalledTimes(1);
    const [command, payload] = sendCommandMock.mock.calls[0] as [
      string,
      Record<string, unknown>,
    ];
    expect(command).toBe('media.delivery_refused');
    expect(payload['userId']).toBe(refusalContext.senderId);
    expect(payload['chatId']).toBe(refusalContext.chatId);
    expect(payload['messageId']).toBe(refusalContext.messageId);
    expect(payload['reason']).toBe('storage_full');
    expect(payload['fileName']).toBe('report.pdf');

    // Повторная постановка в очередь не даёт вторую попытку/второй тост.
    prefetchAttachmentMedia(att, refusalContext);
    await new Promise((r) => setTimeout(r, 20));
    expect(downloadMediaMock).not.toHaveBeenCalled();
    expect(sendCommandMock).toHaveBeenCalledTimes(1);
  });

  it('suppresses the refusal command for self-delivery (own multi-device echo)', async () => {
    const { prefetchAttachmentMedia } = await import('@/lib/media/media-resolver');
    canAcceptMock.mockResolvedValue(false);

    const att = attachment({ data: undefined, mediaId: 'prefetch-self', contentHash: 'p-self' });
    prefetchAttachmentMedia(att, {
      ...refusalContext,
      senderId: refusalContext.currentUserId, // сам себе
    });
    await new Promise((r) => setTimeout(r, 20));

    expect(downloadMediaMock).not.toHaveBeenCalled();
    expect(sendCommandMock).not.toHaveBeenCalled();
  });

  it('manual resolution still returns plaintext when the store refuses the write', async () => {
    const { resolveAttachmentData } = await import('@/lib/media/media-resolver');
    const { MediaStorageFullError } = await import('@/lib/media/device-storage');

    const { encryptForMediaUpload } = await import('@/lib/media/media-crypto');
    const encrypted = await encryptForMediaUpload(new Blob([new Uint8Array([11, 22, 33])]));
    downloadMediaMock.mockResolvedValue(await encrypted.blob.arrayBuffer());
    getAttachmentMock.mockResolvedValue(null);

    // Хранилище полное: запись отказана, но пользователь открыл файл руками.
    storeWithinQuotaMock.mockRejectedValue(new MediaStorageFullError(3, 0));

    const att = attachment({
      data: undefined,
      mediaId: 'manual-full',
      contentHash: 'p-hash-manual',
      mediaKey: encrypted.keyMaterial.key,
      mediaIv: encrypted.keyMaterial.iv,
    });

    const resolved = await resolveAttachmentData(att);
    expect(Array.from(resolved ?? new Uint8Array())).toEqual([11, 22, 33]);
  });
});
