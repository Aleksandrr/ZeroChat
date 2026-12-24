import { beforeEach, describe, expect, it, vi } from 'vitest';

// Мост знает ОБЕ стороны: сырой IDB (мокаем) и квоту-стор (реальный).
const { hasAttachmentMock, getStorageInfoMock, storeAttachmentMock } = vi.hoisted(() => ({
  hasAttachmentMock: vi.fn(),
  getStorageInfoMock: vi.fn(),
  storeAttachmentMock: vi.fn(),
}));
vi.mock('@/lib/messages/attachments', () => ({
  hasAttachment: hasAttachmentMock,
  getStorageInfo: getStorageInfoMock,
  storeAttachment: storeAttachmentMock,
}));

import {
  canAcceptAttachment,
  refreshDeviceStorageUsage,
  resetReservationForTests,
  storeAttachmentWithinQuota,
} from '@/lib/media/attachment-store';
import {
  MediaStorageFullError,
  resetDeviceStorageForTests,
  useDeviceStorageStore,
} from '@/lib/media/device-storage';

const GB = 1024 ** 3;

beforeEach(() => {
  resetDeviceStorageForTests();
  resetReservationForTests();
  hasAttachmentMock.mockReset();
  getStorageInfoMock.mockReset();
  storeAttachmentMock.mockReset();
});

describe('attachment-store: write admission (device quota)', () => {
  it('accepts a new write that fits and bumps the optimistic usage', async () => {
    getStorageInfoMock.mockResolvedValue({ usedBytes: 0, itemCount: 0 });
    storeAttachmentMock.mockResolvedValue(undefined);
    useDeviceStorageStore.setState({ limitBytes: 2 * GB });

    await storeAttachmentWithinQuota('hash-1', new Uint8Array(1024));

    expect(storeAttachmentMock).toHaveBeenCalledTimes(1);
    expect(useDeviceStorageStore.getState().usedBytes).toBe(1024);
    expect(useDeviceStorageStore.getState().itemCount).toBe(1);
  });

  it('refuses a new write that would exceed the limit', async () => {
    getStorageInfoMock.mockResolvedValue({ usedBytes: 2 * GB - 100, itemCount: 1 });
    hasAttachmentMock.mockResolvedValue(false);
    useDeviceStorageStore.setState({ usedBytes: 2 * GB - 100, limitBytes: 2 * GB });

    await expect(
      storeAttachmentWithinQuota('hash-2', new Uint8Array(1000)),
    ).rejects.toBeInstanceOf(MediaStorageFullError);
    expect(storeAttachmentMock).not.toHaveBeenCalled();
  });

  it('always admits a dedup hit (no size growth)', async () => {
    hasAttachmentMock.mockResolvedValue(true);
    useDeviceStorageStore.setState({ usedBytes: 2 * GB, limitBytes: 2 * GB }); // уже full

    await storeAttachmentWithinQuota('known-hash', new Uint8Array(5));
    expect(storeAttachmentMock).toHaveBeenCalledTimes(1);
  });

  it('respects the in-flight reservation when admitting concurrent writes', async () => {
    getStorageInfoMock.mockResolvedValue({ usedBytes: 0, itemCount: 0 });
    hasAttachmentMock.mockResolvedValue(false);
    storeAttachmentMock.mockResolvedValue(undefined);
    useDeviceStorageStore.setState({ limitBytes: 1 * GB });

    // Первый префетч зарезервировал почти всю квоту…
    expect(await canAcceptAttachment(1 * GB - 100)).toBe(true);
    const { reserveAttachmentBytes } = await import('@/lib/media/attachment-store');
    reserveAttachmentBytes(1 * GB - 100);

    // …второй не помещается с учётом резерва.
    expect(await canAcceptAttachment(200)).toBe(false);
  });

  it('unlimited mode admits everything while the browser has not refused', async () => {
    useDeviceStorageStore.setState({ limitBytes: null });
    hasAttachmentMock.mockResolvedValue(false);
    storeAttachmentMock.mockResolvedValue(undefined);

    expect(await canAcceptAttachment(Number.MAX_SAFE_INTEGER)).toBe(true);
    await storeAttachmentWithinQuota('hash-3', new Uint8Array(7));
    expect(storeAttachmentMock).toHaveBeenCalledTimes(1);
  });

  it('browser QuotaExceeded flips the red-flag state and maps to MediaStorageFullError', async () => {
    useDeviceStorageStore.setState({ limitBytes: null }); // ∞
    hasAttachmentMock.mockResolvedValue(false);
    const quotaError = new Error('The quota has been exceeded');
    quotaError.name = 'QuotaExceededError';
    storeAttachmentMock.mockRejectedValue(quotaError);

    await expect(
      storeAttachmentWithinQuota('hash-4', new Uint8Array(10)),
    ).rejects.toBeInstanceOf(MediaStorageFullError);
    expect(useDeviceStorageStore.getState().browserQuotaExceeded).toBe(true);

    // Пока браузер отказал — даже ∞ больше не принимает.
    expect(await canAcceptAttachment(1)).toBe(false);
  });

  it('refreshDeviceStorageUsage stores the measured usage', async () => {
    getStorageInfoMock.mockResolvedValue({ usedBytes: 1234, itemCount: 7 });
    await refreshDeviceStorageUsage();
    expect(useDeviceStorageStore.getState().usedBytes).toBe(1234);
    expect(useDeviceStorageStore.getState().itemCount).toBe(7);
  });
});
