/**
 * INTEGRATION TESTING — media RELAY semantics (owner directive
 * 2026-09-19): per-device delivery tracking, drop-on-full-delivery,
 * TTL sweeping and relay-buffer accounting against a real PostgreSQL
 * database via fastify.inject(). Split from media.integration.test.ts
 * (§1.11 file-size hygiene); the upload/download/access-control half
 * lives there.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const REPO_ROOT = resolve(__dirname, '../../..');
const DB_NAME = 'zerochat_media_relay_int';

process.env['NODE_ENV'] = 'test';
process.env['RATE_LIMIT_MAX'] = '100000';
process.env['AUTH_RATE_LIMIT_MAX'] = '100000';
process.env['LOGIN_RATE_LIMIT_MAX'] = '100000';
process.env['AUTH_RATE_LIMIT_WINDOW_MS'] = '60000';
process.env['REGISTRATION_MODE'] = 'open';

// Isolated blob storage for this run.
const MEDIA_DIR = mkdtempSync(`${tmpdir()}/zerochat-media-relay-test-`);
process.env['MEDIA_STORAGE_PATH'] = MEDIA_DIR;

let app: Awaited<ReturnType<typeof import('../../server.js').buildServer>>;

async function register(username: string): Promise<{ token: string; userId: string }> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/register',
    payload: { username, password: 'Sup3rSecret!' },
  });
  expect(res.statusCode).toBe(200);
  const body = res.json();
  return { token: body.data.accessToken, userId: body.user.id };
}

async function createPrivateChat(token: string, contactUsername: string): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/chats',
    headers: { authorization: `Bearer ${token}` },
    payload: { contactUsername },
  });
  expect(res.statusCode).toBe(200);
  return res.json().data.chatId as string;
}

async function uploadMedia(token: string, payload: Buffer) {
  return app.inject({
    method: 'POST',
    url: '/api/media',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/octet-stream' },
    payload,
  });
}

/** Poll until fn() resolves truthy or the timeout hits (delivery tracking
 *  runs on the response 'finish' event — async wrt the inject() promise). */
async function waitUntil(fn: () => Promise<boolean>, ms = 3000): Promise<boolean> {
  const deadline = Date.now() + ms;
  for (;;) {
    if (await fn()) return true;
    if (Date.now() > deadline) return false;
    await new Promise((r) => setTimeout(r, 25));
  }
}

beforeAll(async () => {
  execSync(
    `node -e "const {Client}=require('${REPO_ROOT}/node_modules/pg');(async()=>{const c=new Client('postgresql://postgres@127.0.0.1:5432/postgres');await c.connect();await c.query('DROP DATABASE IF EXISTS ${DB_NAME} WITH (FORCE)');await c.query('CREATE DATABASE ${DB_NAME}');await c.end();})().catch(e=>{console.error(e.message);process.exit(1)})"`,
    { stdio: 'pipe' },
  );
  execSync('npx prisma migrate deploy', {
    cwd: REPO_ROOT,
    env: { ...process.env, DATABASE_URL: `postgresql://postgres@127.0.0.1:5432/${DB_NAME}` },
    stdio: 'pipe',
  });
  process.env['DATABASE_URL'] = `postgresql://postgres@127.0.0.1:5432/${DB_NAME}`;

  const { buildServer } = await import('../../server.js');
  app = await buildServer();
  await app.ready();
});

afterAll(async () => {
  await app.close();
  rmSync(MEDIA_DIR, { recursive: true, force: true });
});

// sweepExpiredMedia moved to services/media-relay.ts in this iteration.
describe('Media relay: delivery tracking (owner directive 2026-09-19)', () => {
  it('drops the blob once every participant device has fetched it', async () => {
    const { prisma } = await import('../../prisma/client.js');
    const { linkMediaToChat } = await import('../../services/media.js');

    const alice = await register('relay_alice');
    const bob = await register('relay_bob');
    const chatId = await createPrivateChat(alice.token, 'relay_bob');

    const blob = Buffer.from('relay-delivery-payload-0123456789');
    const up = await uploadMedia(alice.token, blob);
    expect(up.statusCode).toBe(201);
    const mediaId = up.json().data.mediaId as string;
    expect(await linkMediaToChat([mediaId], chatId, alice.userId)).toBe(1);

    // Owner fetches — bob's device has not: still relayed.
    const ownerGet = await app.inject({
      method: 'GET',
      url: `/api/media/${mediaId}`,
      headers: { authorization: `Bearer ${alice.token}` },
    });
    expect(ownerGet.statusCode).toBe(200);

    const ownerRecorded = await waitUntil(async () => {
      const count = await prisma.mediaDelivery.count({ where: { mediaId } });
      return count >= 1;
    });
    expect(ownerRecorded).toBe(true);
    expect(await prisma.mediaObject.findUnique({ where: { id: mediaId } })).not.toBeNull();

    // Recipient fetches — both active devices (one per user) are served.
    const bobGet = await app.inject({
      method: 'GET',
      url: `/api/media/${mediaId}`,
      headers: { authorization: `Bearer ${bob.token}` },
    });
    expect(bobGet.statusCode).toBe(200);
    expect(Buffer.from(bobGet.body)).toEqual(blob);

    const dropped = await waitUntil(
      async () => (await prisma.mediaObject.findUnique({ where: { id: mediaId } })) === null,
    );
    expect(dropped).toBe(true);

    // Post-drop: nobody can fetch it anymore, and delivery rows cascaded.
    const gone = await app.inject({
      method: 'GET',
      url: `/api/media/${mediaId}`,
      headers: { authorization: `Bearer ${alice.token}` },
    });
    expect(gone.statusCode).toBe(404);
    expect(await prisma.mediaDelivery.count({ where: { mediaId } })).toBe(0);
  });

  it('partial delivery keeps the blob relayed', async () => {
    const { prisma } = await import('../../prisma/client.js');
    const { linkMediaToChat } = await import('../../services/media.js');

    const alice = await register('relay_partial_alice');
    await register('relay_partial_bob');
    const chatId = await createPrivateChat(alice.token, 'relay_partial_bob');

    const up = await uploadMedia(alice.token, Buffer.from('partial-delivery'));
    expect(up.statusCode).toBe(201);
    const mediaId = up.json().data.mediaId as string;
    expect(await linkMediaToChat([mediaId], chatId, alice.userId)).toBe(1);

    // Only the owner fetches; the recipient never does → still relayed.
    const res = await app.inject({
      method: 'GET',
      url: `/api/media/${mediaId}`,
      headers: { authorization: `Bearer ${alice.token}` },
    });
    expect(res.statusCode).toBe(200);
    await waitUntil(async () =>
      (await prisma.mediaDelivery.count({ where: { mediaId } })) >= 1,
    );
    expect(await prisma.mediaObject.findUnique({ where: { id: mediaId } })).not.toBeNull();
  });
});

describe('Media relay: TTL sweeper', () => {
  it('drops expired linked blobs, abandoned unlinked uploads and stale tmp files', async () => {
    const { prisma } = await import('../../prisma/client.js');
    const { linkMediaToChat } = await import('../../services/media.js');
    const { sweepExpiredMedia } = await import('../../services/media-relay.js');

    const alice = await register('relay_ttl_alice');
    await register('relay_ttl_bob');
    const chatId = await createPrivateChat(alice.token, 'relay_ttl_bob');

    const DAY = 24 * 60 * 60 * 1000;
    const old = new Date(Date.now() - 31 * DAY);
    const recent = new Date(Date.now() - 5 * DAY);

    // 1) linked + older than MEDIA_TTL_DAYS (30d default) → expired
    const expiredUp = await uploadMedia(alice.token, Buffer.from('expired-linked'));
    const expiredId = expiredUp.json().data.mediaId as string;
    expect(await linkMediaToChat([expiredId], chatId, alice.userId)).toBe(1);

    // 2) unlinked (never sent) + older than 24h → abandoned
    const unlinkedUp = await uploadMedia(alice.token, Buffer.from('abandoned-unlinked'));
    const unlinkedId = unlinkedUp.json().data.mediaId as string;

    // 3) linked + fresh (5d < 30d) → must survive
    const freshUp = await uploadMedia(alice.token, Buffer.from('fresh-linked-survives'));
    const freshId = freshUp.json().data.mediaId as string;
    expect(await linkMediaToChat([freshId], chatId, alice.userId)).toBe(1);

    await prisma.mediaObject.update({ where: { id: expiredId }, data: { createdAt: old } });
    await prisma.mediaObject.update({ where: { id: unlinkedId }, data: { createdAt: old } });
    await prisma.mediaObject.update({ where: { id: freshId }, data: { createdAt: recent } });

    // 4) stale tmp upload (crashed stream) — older than the unlinked TTL
    const staleTmp = join(MEDIA_DIR, 'deadbeefdeadbeefdeadbeefdeadbeef.tmp');
    writeFileSync(staleTmp, 'orphan');
    utimesSync(staleTmp, old, old);

    const result = await sweepExpiredMedia();
    expect(result.expired).toBe(1);
    expect(result.unlinked).toBe(1);
    expect(result.tmp).toBe(1);
    expect(result.errors).toBe(0);

    expect(await prisma.mediaObject.findUnique({ where: { id: expiredId } })).toBeNull();
    expect(await prisma.mediaObject.findUnique({ where: { id: unlinkedId } })).toBeNull();
    expect(await prisma.mediaObject.findUnique({ where: { id: freshId } })).not.toBeNull();
    expect(existsSync(staleTmp)).toBe(false);
    expect(existsSync(join(MEDIA_DIR, 'nonexistent-check'))).toBe(false);
  });
});

describe('Relay buffer accounting (service-level)', () => {
  it('undelivered media count toward the relay buffer; delivered media free it', async () => {
    const { prisma } = await import('../../prisma/client.js');
    const { linkMediaToChat } = await import('../../services/media.js');
    const { getUserStorageQuota } = await import('../../services/storage-quota.js');

    const alice = await register('relay_quota_alice');
    const bob = await register('relay_quota_bob');
    const chatId = await createPrivateChat(alice.token, 'relay_quota_bob');

    const before = await getUserStorageQuota(alice.userId);

    const blob = Buffer.alloc(1500, 0x42);
    const up = await uploadMedia(alice.token, blob);
    expect(up.statusCode).toBe(201);
    const mediaId = up.json().data.mediaId as string;
    expect(await linkMediaToChat([mediaId], chatId, alice.userId)).toBe(1);

    // Undelivered: the bytes sit in the transit buffer.
    const during = await getUserStorageQuota(alice.userId);
    expect(during.usedBytes - before.usedBytes).toBeGreaterThanOrEqual(blob.length);

    // Full delivery drops the blob → the buffer frees again.
    for (const token of [alice.token, bob.token]) {
      const res = await app.inject({
        method: 'GET',
        url: `/api/media/${mediaId}`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(200);
    }
    const freed = await waitUntil(async () => {
      const q = await getUserStorageQuota(alice.userId);
      return q.usedBytes <= before.usedBytes;
    });
    expect(freed).toBe(true);
    expect(await prisma.mediaObject.findUnique({ where: { id: mediaId } })).toBeNull();
  });
});
