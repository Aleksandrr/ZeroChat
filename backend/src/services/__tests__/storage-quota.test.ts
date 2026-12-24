/**
 * Storage Quota Service — поведенческие тесты.
 *
 * Перенесены с удалённого роута GET /api/storage/quota (завершение вычистки
 * мёртвого API iter63: роут не имел UI-вызовов; живой потребитель квоты —
 * checkQuotaBeforeSend в services/media.ts на пути загрузки медиа).
 *
 * Квота — анти-абьюз граница ТРАНЗИТНОГО буфера (pending-сообщения +
 * недоставленные блобы, 1 GB), а не аккаунтовое хранилище.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';

// DATABASE_URL must be set BEFORE the Prisma client module is imported
// (vitest does not load backend/.env into process.env). Same pattern as
// chats.test.ts, pointed at the shared test database.
process.env['DATABASE_URL'] =
  'postgresql://postgres@127.0.0.1:5432/zerochat_test';

const { prisma } = await import('../../prisma/client.js');
import type * as StorageQuota from '../storage-quota.js';
const { getUserStorageQuota, checkQuotaBeforeSend, STORAGE_QUOTA } =
  (await import('../storage-quota.js')) as typeof StorageQuota;
const { formatBytes } = await import('../../utils/shared.js');

describe('Storage Quota Service', () => {
  let userId: string;

  beforeAll(async () => {
    const user = await prisma.user.create({
      data: {
        username: `quota_user_${Date.now()}`,
        displayName: 'Quota Test',
        password: 'hashed_password',
      },
    });
    userId = user.id;
  });

  afterAll(async () => {
    await prisma.user.delete({ where: { id: userId } });
    await prisma.$disconnect();
  });

  it('fresh user: 0 used, 1 GB transit limit, full availability', async () => {
    const quota = await getUserStorageQuota(userId);
    expect(quota.usedBytes).toBe(0);
    expect(quota.maxBytes).toBe(STORAGE_QUOTA.MAX_BYTES);
    expect(quota.maxBytes).toBeGreaterThan(0);
    expect(quota.availableBytes).toBe(quota.maxBytes);
    expect(quota.percentUsed).toBe(0);
  });

  it('checkQuotaBeforeSend allows a small pending payload', async () => {
    const check = await checkQuotaBeforeSend(userId, 1024);
    expect(check.allowed).toBe(true);
    expect(check.currentUsage).toBe(0);
    expect(check.newUsage).toBe(1024);
    expect(check.exceededBy).toBeUndefined();
  });

  it('checkQuotaBeforeSend rejects a payload over the limit', async () => {
    const check = await checkQuotaBeforeSend(userId, STORAGE_QUOTA.MAX_BYTES + 1);
    expect(check.allowed).toBe(false);
    expect(check.exceededBy).toBe(1);
    expect(check.newUsage).toBe(STORAGE_QUOTA.MAX_BYTES + 1);
  });

  it('formatBytes renders human-readable sizes', async () => {
    expect(formatBytes(0)).toContain('0');
    expect(formatBytes(STORAGE_QUOTA.MAX_BYTES)).toContain('GB');
  });
});
