/**
 * Avatar cache (директива 2026-09-22: клиентский кеш аватарок).
 *
 * Contract under test:
 *  - write-through: cacheAvatar пишет последнюю версию, null/'' удаляет;
 *  - только data:URI кешируются (легаси-URL и мусор не пишем);
 *  - идентичная запись не дублируется (no write-шума);
 *  - чтение: memo + IndexedDB, null при отсутствии/сбое;
 *  - stats: bytes + count для настроек;
 *  - clear: полное удаление БД;
 *  - вытеснение: сверх AVATAR_CACHE_LIMIT_BYTES уходят самые старые;
 *  - cacheAvatarsFromChats: аватарки чата + участников одним вызовом.
 */

import 'fake-indexeddb/auto';

import { afterAll, describe, expect, it } from 'vitest';

import {
  AVATAR_CACHE_LIMIT_BYTES,
  cacheAvatar,
  cacheAvatarsFromChats,
  clearAvatarCache,
  getAllCachedAvatars,
  getAvatarCacheStats,
  getCachedAvatar,
  setAvatarCacheLimitForTests,
} from '@/lib/avatar/avatar-cache';

const URI_1 = 'data:image/webp;base64,AAAAAAAAAAAAAAAA';
const URI_2 = 'data:image/png;base64,BBBBBBBBBBBBBBBB';
const URI_BIG = `data:image/webp;base64,${'C'.repeat(2048)}`;

afterAll(async () => {
  await clearAvatarCache();
});

describe('cacheAvatar / getCachedAvatar', () => {
  it('roundtrips a data-URI write and read', async () => {
    await cacheAvatar('user', 'u1', URI_1);
    expect(await getCachedAvatar('user', 'u1')).toBe(URI_1);
  });

  it('keeps user and chat namespaces separate', async () => {
    await cacheAvatar('user', 'same', URI_1);
    await cacheAvatar('chat', 'same', URI_2);
    expect(await getCachedAvatar('user', 'same')).toBe(URI_1);
    expect(await getCachedAvatar('chat', 'same')).toBe(URI_2);
  });

  it('null and empty string delete the record (avatar removed)', async () => {
    await cacheAvatar('user', 'u2', URI_1);
    await cacheAvatar('user', 'u2', null);
    expect(await getCachedAvatar('user', 'u2')).toBeNull();

    await cacheAvatar('user', 'u3', URI_1);
    await cacheAvatar('user', 'u3', '');
    expect(await getCachedAvatar('user', 'u3')).toBeNull();
  });

  it('ignores non-data-URI values (legacy URLs are not cached)', async () => {
    await cacheAvatar('user', 'u4', 'https://legacy.example.com/a.png');
    expect(await getCachedAvatar('user', 'u4')).toBeNull();
  });

  it('overwrites the previous version of the same entity', async () => {
    await cacheAvatar('user', 'u5', URI_1);
    await cacheAvatar('user', 'u5', URI_2);
    expect(await getCachedAvatar('user', 'u5')).toBe(URI_2);
  });

  it('empty entityId is a no-op', async () => {
    await cacheAvatar('user', '', URI_1);
    expect(await getCachedAvatar('user', '')).toBeNull();
  });
});

describe('stats and clear', () => {
  it('reports bytes and count, then zeroes after clear', async () => {
    await cacheAvatar('user', 's1', URI_1);
    await cacheAvatar('chat', 's2', URI_2);

    const before = await getAvatarCacheStats();
    expect(before.count).toBeGreaterThanOrEqual(2);
    expect(before.bytes).toBeGreaterThan(0);

    await clearAvatarCache();

    const after = await getAvatarCacheStats();
    expect(after).toEqual({ bytes: 0, count: 0 });
    expect(await getCachedAvatar('user', 's1')).toBeNull();
    expect(await getAllCachedAvatars()).toEqual(new Map());
  });
});

describe('identical write is a no-op', () => {
  it('does not grow the store when the same value is cached twice', async () => {
    await cacheAvatar('user', 'w1', URI_1);
    const first = await getAvatarCacheStats();
    await cacheAvatar('user', 'w1', URI_1);
    const second = await getAvatarCacheStats();
    expect(second.count).toBe(first.count);
    expect(second.bytes).toBe(first.bytes);
  });
});

describe('eviction over the cap', () => {
  it('evicts oldest records first when the limit is exceeded', async () => {
    await clearAvatarCache();

    // Мини-кап вместо боевых 32 МиБ: три записи URI_BIG (≈4,2 КБ каждая)
    // при капе «две с половиной» → самая старая вытесняется. Проверяем
    // сам механизм, а не масштаб (прод-кап слишком велик для юнит-теста).
    const recordBytes = URI_BIG.length * 2 + 128;
    setAvatarCacheLimitForTests(Math.floor(recordBytes * 2.5));
    try {
      await cacheAvatar('user', 'ev-0', URI_BIG);
      await cacheAvatar('user', 'ev-1', URI_BIG);
      await cacheAvatar('user', 'ev-2', URI_BIG); // превышение → ev-0 вытеснен

      const stats = await getAvatarCacheStats();
      expect(stats.count).toBe(2);
      expect(stats.bytes).toBeLessThanOrEqual(Math.floor(recordBytes * 2.5));

      // Самая старая вытеснена, последние две — на месте.
      expect(await getCachedAvatar('user', 'ev-0')).toBeNull();
      expect(await getCachedAvatar('user', 'ev-1')).toBe(URI_BIG);
      expect(await getCachedAvatar('user', 'ev-2')).toBe(URI_BIG);
    } finally {
      setAvatarCacheLimitForTests(AVATAR_CACHE_LIMIT_BYTES);
    }
  });
});

describe('self-healing: store-less database', () => {
  it('recreates the database when it exists without the object store', async () => {
    await clearAvatarCache();

    // Симулируем повреждение: сторонний код открыл БД без версии —
    // создалась пустая v1 без стора (именно это ломало кеш вживую:
    // onupgradeneeded больше не сработает).
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open('zerochat-avatar-cache');
      request.onsuccess = () => {
        request.result.close();
        resolve();
      };
      request.onerror = () => reject(request.error);
    });
    const broken = await new Promise<boolean>((resolve, reject) => {
      const request = indexedDB.open('zerochat-avatar-cache');
      request.onsuccess = () => {
        const has = request.result.objectStoreNames.contains('avatars');
        request.result.close();
        resolve(has);
      };
      request.onerror = () => reject(request.error);
    });
    expect(broken).toBe(false); // предусловие: БД без стора

    // cacheAvatar должен самолечиться: снести пустую базу, создать стор,
    // записать. Раньше запись молча падала навсегда.
    await cacheAvatar('user', 'heal-1', URI_1);
    expect(await getCachedAvatar('user', 'heal-1')).toBe(URI_1);

    const stats = await getAvatarCacheStats();
    expect(stats.count).toBeGreaterThanOrEqual(1);
  });
});

describe('cacheAvatarsFromChats', () => {
  it('caches chat and participant avatars in one call', async () => {
    await clearAvatarCache();
    await cacheAvatarsFromChats([
      {
        id: 'chat-1',
        avatar: URI_2,
        participants: [
          { id: 'p1', avatar: URI_1 },
          { id: 'p2', avatar: null }, // нет аватарки — запись удаляется/не создаётся
          { id: 'p3' }, // undefined — не знаем, запись не трогаем
        ],
      },
      { id: 'chat-2', participants: [] },
    ]);

    expect(await getCachedAvatar('chat', 'chat-1')).toBe(URI_2);
    expect(await getCachedAvatar('user', 'p1')).toBe(URI_1);
    expect(await getCachedAvatar('user', 'p2')).toBeNull();
    expect(await getCachedAvatar('user', 'p3')).toBeNull();
    expect(await getCachedAvatar('chat', 'chat-2')).toBeNull();
  });
});
