/**
 * INTEGRATION TESTING — E2EE media streaming channel (audit rec. P1-2)
 * and input-name sanitization (rec. P1-1) against a real PostgreSQL
 * database via fastify.inject().
 *
 * Covers:
 *   POST /api/media   — auth, content-type, size/hash validation, caps
 *   GET  /api/media/:id — owner access, participant access via chat
 *                         linking (owner-only, first-wins), 403/404/410,
 *                         relay delivery tracking (auto-drop after the
 *                         last required device fetched the blob)
 *   DELETE /api/media/:id — owner-only removal
 *   relay TTL — sweepExpiredMedia drops expired/abandoned blobs
 *   relay buffer — storage-quota service accounting (undelivered only)
 *   sanitize — displayName / group title payloads neutralized end-to-end
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';

const REPO_ROOT = resolve(__dirname, '../../..');
const DB_NAME = 'zerochat_media_int';

// Raise rate limits BEFORE importing the app (options are read at import).
process.env['NODE_ENV'] = 'test';
process.env['RATE_LIMIT_MAX'] = '100000';
process.env['AUTH_RATE_LIMIT_MAX'] = '100000';
process.env['LOGIN_RATE_LIMIT_MAX'] = '100000';
process.env['AUTH_RATE_LIMIT_WINDOW_MS'] = '60000';
// Registration gate (post-#24 feature, absent in the parallel line this
// test was written for): open mode so media cases can create users freely.
process.env['REGISTRATION_MODE'] = 'open';

// Isolated blob storage for this run.
const MEDIA_DIR = mkdtempSync(`${tmpdir()}/zerochat-media-test-`);
process.env['MEDIA_STORAGE_PATH'] = MEDIA_DIR;

let app: Awaited<ReturnType<typeof import('../../server.js').buildServer>>;

function sha256Hex(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

async function register(username: string, displayName?: string): Promise<{ token: string; userId: string }> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/register',
    payload: { username, password: 'Sup3rSecret!', displayName },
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

async function uploadMedia(token: string, payload: Buffer, extraHeaders: Record<string, string> = {}) {
  return app.inject({
    method: 'POST',
    url: '/api/media',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/octet-stream',
      ...extraHeaders,
    },
    payload,
  });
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

describe('Media upload (POST /api/media)', () => {
  it('requires authentication', async () => {
    const res = await uploadMedia('', Buffer.from('secret-bytes'));
    expect(res.statusCode).toBe(401);
  });

  it('rejects a non-octet-stream content type', async () => {
    const { token } = await register('media_user1');
    const res = await app.inject({
      method: 'POST',
      url: '/api/media',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      payload: JSON.stringify({ a: 1 }),
    });
    expect(res.statusCode).toBe(415);
    expect(res.json().code).toBe('MEDIA_UNSUPPORTED_MEDIA_TYPE');
  });

  it('uploads a binary blob and returns id/size/sha256', async () => {
    const { token } = await register('media_user2');
    const blob = Buffer.from(Array.from({ length: 4096 }, (_, i) => i % 251));
    const res = await uploadMedia(token, blob, { 'x-media-sha256': sha256Hex(blob) });

    expect(res.statusCode).toBe(201);
    const data = res.json().data;
    expect(data.mediaId).toBeTruthy();
    expect(data.size).toBe(blob.length);
    expect(data.sha256).toBe(sha256Hex(blob));
  });

  it('rejects a wrong declared sha256', async () => {
    const { token } = await register('media_user3');
    const blob = Buffer.from('integrity-check');
    const res = await uploadMedia(token, blob, { 'x-media-sha256': 'deadbeef'.repeat(8) });
    expect(res.statusCode).toBe(422);
    expect(res.json().code).toBe('MEDIA_HASH_MISMATCH');
  });

  it('rejects a body larger than its declared size (stream cap)', async () => {
    const { token } = await register('media_user4');
    const blob = Buffer.alloc(2048, 0x41);
    // declared 10 bytes → hard cap 11 bytes → aborts mid-stream with 413
    const res = await uploadMedia(token, blob, { 'x-media-size': '10' });
    expect(res.statusCode).toBe(413);
    expect(res.json().code).toBe('MEDIA_TOO_LARGE');
  });

  it('rejects an empty body', async () => {
    const { token } = await register('media_user5');
    const res = await uploadMedia(token, Buffer.alloc(0), { 'x-media-size': '0' });
    expect(res.statusCode).toBe(400);
  });
});

describe('Media download & access control (GET /api/media/:id)', () => {
  let aliceToken = '';
  let bobToken = '';
  let carolToken = '';
  let chatId = '';
  let mediaId = '';
  const blob = Buffer.from('opaque-e2ee-ciphertext-blob-0123456789');

  beforeAll(async () => {
    const alice = await register('media_alice');
    const bob = await register('media_bob');
    const carol = await register('media_carol');
    aliceToken = alice.token;
    bobToken = bob.token;
    carolToken = carol.token;

    chatId = await createPrivateChat(aliceToken, 'media_bob');

    const res = await uploadMedia(aliceToken, blob);
    expect(res.statusCode).toBe(201);
    mediaId = res.json().data.mediaId;
  });

  it('owner can download the exact bytes', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/media/${mediaId}`,
      headers: { authorization: `Bearer ${aliceToken}` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/octet-stream');
    expect(res.headers['x-media-sha256']).toBe(sha256Hex(blob));
    expect(Buffer.from(res.body)).toEqual(blob);
  });

  it('unauthenticated download → 401', async () => {
    const res = await app.inject({ method: 'GET', url: `/api/media/${mediaId}` });
    expect(res.statusCode).toBe(401);
  });

  it('unlinked media is owner-only: another user gets 403', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/media/${mediaId}`,
      headers: { authorization: `Bearer ${carolToken}` },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe('MEDIA_FORBIDDEN');
  });

  it('linking to a chat grants access to chat participants', async () => {
    // The WS handler calls linkMediaToChat on the first referencing
    // message — here we exercise the same service-level semantics.
    const { linkMediaToChat } = await import('../../services/media.js');
    const linked = await linkMediaToChat([mediaId], chatId, 'owner-will-be-overwritten-by-filter');
    // owner id matters: pass the real one through the service API.
    expect(linked).toBe(0); // wrong owner id → no link (owner-only guard)

    const { prisma } = await import('../../prisma/client.js');
    const alice = await prisma.user.findUnique({ where: { username: 'media_alice' }, select: { id: true } });
    const realLinked = await linkMediaToChat([mediaId], chatId, alice!.id);
    expect(realLinked).toBe(1);

    // A non-participant (carol) still cannot download — checked BEFORE
    // bob's fetch below: once every required device is served, the relay
    // drops the blob and carol's 403 would turn into a 404.
    const carolRes = await app.inject({
      method: 'GET',
      url: `/api/media/${mediaId}`,
      headers: { authorization: `Bearer ${carolToken}` },
    });
    expect(carolRes.statusCode).toBe(403);

    // Participant (bob) may now download…
    const bobRes = await app.inject({
      method: 'GET',
      url: `/api/media/${mediaId}`,
      headers: { authorization: `Bearer ${bobToken}` },
    });
    expect(bobRes.statusCode).toBe(200);
    expect(Buffer.from(bobRes.body)).toEqual(blob);
  });

  it('a participant cannot re-link someone else’s media to their own chat', async () => {
    // Fresh blob: the previous one may already be relay-dropped (both the
    // owner's and the recipient's devices fetched it in the test above).
    const fresh = await uploadMedia(aliceToken, blob);
    expect(fresh.statusCode).toBe(201);
    const freshId = fresh.json().data.mediaId as string;

    const { linkMediaToChat } = await import('../../services/media.js');
    const { prisma } = await import('../../prisma/client.js');
    const carol = await prisma.user.findUnique({ where: { username: 'media_carol' }, select: { id: true } });
    const alice = await prisma.user.findUnique({ where: { username: 'media_alice' }, select: { id: true } });
    expect(await linkMediaToChat([freshId], chatId, alice!.id)).toBe(1);

    const carolChat = await createPrivateChat(carolToken, 'media_bob');

    // Carol references alice's freshId in her own chat — already linked,
    // and she is not the owner anyway: no re-link, no access.
    const linked = await linkMediaToChat([freshId], carolChat, carol!.id);
    expect(linked).toBe(0);

    const res = await app.inject({
      method: 'GET',
      url: `/api/media/${freshId}`,
      headers: { authorization: `Bearer ${carolToken}` },
    });
    expect(res.statusCode).toBe(403);
  });

  it('unknown / malformed ids → 404 without touching the filesystem', async () => {
    for (const bad of ['does-not-exist-aaaaaaaaaaaaaaaa', '../etc/passwd', '%2e%2e%2f']) {
      const res = await app.inject({
        method: 'GET',
        url: `/api/media/${encodeURIComponent(bad)}`,
        headers: { authorization: `Bearer ${aliceToken}` },
      });
      expect(res.statusCode).toBe(404);
    }
  });
});

// describe('Media deletion (DELETE /api/media/:id)') удалён (директива
// «вычищаем лишнее api», #63): эндпоинт не имел ни одного вызова из UI —
// блобы дропает delivery-трекинг и TTL-свип релея.

describe('Input sanitization (rec. P1-1, end-to-end)', () => {
  it('register neutralizes a stored-XSS displayName', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        username: 'sanitize_user1',
        password: 'Sup3rSecret!',
        displayName: '<img src=x onerror=alert(1)>',
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().user.displayName).toBe('img src=x onerror=alert(1)');
  });

  it('register falls back to username for an unusable displayName', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username: 'sanitize_user2', password: 'Sup3rSecret!', displayName: '<>\u200B' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().user.displayName).toBe('sanitize_user2');
  });

  it('PATCH /users/me neutralizes the displayName', async () => {
    const { token } = await register('sanitize_user3');
    const res = await app.inject({
      method: 'PATCH',
      url: '/api/users/me',
      headers: { authorization: `Bearer ${token}` },
      payload: { displayName: '"><svg onload=alert(2)>' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.displayName).toBe('"svg onload=alert(2)');
  });

  it('group creation neutralizes the group title', async () => {
    const { token } = await register('sanitize_user4');
    await register('sanitize_user5');
    const res = await app.inject({
      method: 'POST',
      url: '/api/chats/group',
      headers: { authorization: `Bearer ${token}` },
      payload: { name: '<script>alert(document.cookie)</script>', participants: ['sanitize_user5'] },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.name).toBe('scriptalert(document.cookie)/script');
  });
});
