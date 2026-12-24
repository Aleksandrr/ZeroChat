/**
 * INTEGRATION TESTING — avatar system (feature: avatar system).
 *
 * Covers the profile avatar lifecycle through the real HTTP surface:
 *   PATCH /api/users/me  — set / clear / reject avatars (data-URI contract)
 *   POST  /api/chats/group — group avatar validation on creation
 * Plus the at-rest encryption contract (owner directive 2026-09-21):
 *   - the DB column stores the `enc:v1:` envelope, never the plaintext
 *   - every API response path decrypts back to the original data-URI
 *   - the chat list / user lookup surfaces see the plaintext avatar
 *
 * Follows the per-file fresh-database harness (api-test-helpers).
 */
import { execSync } from 'node:child_process';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildTestApp, registerUser, setTestEnv, type TestApp, type TestUser } from './api-test-helpers.js';

const REPO_ROOT = resolve(__dirname, '../../..');
const DB_NAME = 'zerochat_avatar_int';

// Raise rate limits BEFORE importing the app (options are read at import).
setTestEnv();

/** Minimal 1x1 PNG with valid magic bytes. */
const TINY_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const TINY_PNG_URI = `data:image/png;base64,${TINY_PNG_BASE64}`;

let app: TestApp;
let alice: TestUser;
// Loaded AFTER buildTestApp points DATABASE_URL at the fresh test DB —
// a static import would freeze the adapter on the wrong connection string.
let prisma: typeof import('../../prisma/client.js').prisma;

beforeAll(async () => {
  app = await buildTestApp(DB_NAME);
  ({ prisma } = await import('../../prisma/client.js'));
  alice = await registerUser(app, 'avatar_alice');
  await registerUser(app, 'avatar_bob');
}, 120_000);

afterAll(async () => {
  await app.close();
  execSync(
    `node -e "const {Client}=require('${REPO_ROOT}/node_modules/pg');(async()=>{const c=new Client('postgresql://postgres@127.0.0.1:5432/postgres');await c.connect();await c.query('DROP DATABASE IF EXISTS ${DB_NAME} WITH (FORCE)');await c.end();})().catch(e=>{console.error(e.message);process.exit(1)})"`,
    { stdio: 'pipe' },
  );
});

describe('PATCH /users/me — avatar', () => {
  it('sets a valid PNG data-URI avatar and echoes it back', async () => {
    const res = await app.inject({
      method: 'PATCH',
      url: '/api/users/me',
      headers: { authorization: `Bearer ${alice.token}` },
      payload: { avatar: TINY_PNG_URI },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.success).toBe(true);
    expect(body.data.avatar).toBe(TINY_PNG_URI);
  });

  it('persists the avatar — visible on the second fetch path (profile update without avatar keeps it)', async () => {
    const res = await app.inject({
      method: 'PATCH',
      url: '/api/users/me',
      headers: { authorization: `Bearer ${alice.token}` },
      payload: { displayName: 'Alice A.' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.avatar).toBe(TINY_PNG_URI);
  });

  it('clears the avatar with null', async () => {
    const res = await app.inject({
      method: 'PATCH',
      url: '/api/users/me',
      headers: { authorization: `Bearer ${alice.token}` },
      payload: { avatar: null },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.avatar).toBeUndefined();
  });

  it('rejects an external URL (privacy: no third-party fetches)', async () => {
    const res = await app.inject({
      method: 'PATCH',
      url: '/api/users/me',
      headers: { authorization: `Bearer ${alice.token}` },
      payload: { avatar: 'https://example.com/avatar.png' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().success).toBe(false);
  });

  it('rejects SVG data URIs (script vector)', async () => {
    const svg = `data:image/svg+xml;base64,${Buffer.from('<svg onload="alert(1)"/>').toString('base64')}`;
    const res = await app.inject({
      method: 'PATCH',
      url: '/api/users/me',
      headers: { authorization: `Bearer ${alice.token}` },
      payload: { avatar: svg },
    });
    expect(res.statusCode).toBe(400);
  });

  it('rejects a lying MIME label (PNG bytes labeled as webp)', async () => {
    const res = await app.inject({
      method: 'PATCH',
      url: '/api/users/me',
      headers: { authorization: `Bearer ${alice.token}` },
      payload: { avatar: `data:image/webp;base64,${TINY_PNG_BASE64}` },
    });
    expect(res.statusCode).toBe(400);
  });

  it('rejects an oversized payload', async () => {
    const huge = `data:image/png;base64,${'A'.repeat(70_001)}`;
    const res = await app.inject({
      method: 'PATCH',
      url: '/api/users/me',
      headers: { authorization: `Bearer ${alice.token}` },
      payload: { avatar: huge },
    });
    expect(res.statusCode).toBe(400);
  });
});

describe('POST /chats/group — group avatar', () => {
  it('creates a group with a valid data-URI avatar', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/chats/group',
      headers: { authorization: `Bearer ${alice.token}` },
      payload: {
        name: 'Avatar Group',
        participants: ['avatar_bob'],
        avatar: TINY_PNG_URI,
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().success).toBe(true);
  });

  it('rejects a group avatar that is not a data-URI', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/chats/group',
      headers: { authorization: `Bearer ${alice.token}` },
      payload: {
        name: 'Bad Avatar Group',
        participants: ['avatar_bob'],
        avatar: 'https://example.com/g.png',
      },
    });
    expect(res.statusCode).toBe(400);
  });

  it('rejects a group avatar with a lying MIME label', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/chats/group',
      headers: { authorization: `Bearer ${alice.token}` },
      payload: {
        name: 'Lying Mime Group',
        participants: ['avatar_bob'],
        avatar: `data:image/jpeg;base64,${TINY_PNG_BASE64}`,
      },
    });
    expect(res.statusCode).toBe(400);
  });
});

describe('avatar at-rest encryption (owner directive 2026-09-21)', () => {
  it('stores the USER avatar column as an enc:v1: envelope, never plaintext', async () => {
    const res = await app.inject({
      method: 'PATCH',
      url: '/api/users/me',
      headers: { authorization: `Bearer ${alice.token}` },
      payload: { avatar: TINY_PNG_URI },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.avatar).toBe(TINY_PNG_URI);

    const row = await prisma.user.findUnique({
      where: { id: alice.userId },
      select: { avatar: true },
    });
    expect(row?.avatar).toBeTruthy();
    expect(row?.avatar).not.toBe(TINY_PNG_URI);
    expect(row?.avatar?.startsWith('enc:v1:')).toBe(true);
  });

  it('GET /users/:userId decrypts the stored avatar back to the data-URI', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/users/${alice.userId}`,
      headers: { authorization: `Bearer ${alice.token}` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.avatar).toBe(TINY_PNG_URI);
  });

  it('the chat list returns the decrypted participant avatar', async () => {
    // Ensure a private chat exists so alice shows up in her own list with
    // participants populated.
    await app.inject({
      method: 'POST',
      url: '/api/chats',
      headers: { authorization: `Bearer ${alice.token}` },
      payload: { contactUsername: 'avatar_bob' },
    });
    const res = await app.inject({
      method: 'GET',
      url: '/api/chats',
      headers: { authorization: `Bearer ${alice.token}` },
    });
    expect(res.statusCode).toBe(200);
    const chats = res.json().data as Array<{
      participants?: Array<{ userId: string; avatar?: string | null }>;
      otherParticipant?: { userId: string; avatar?: string | null } | null;
    }>;
    const privateChat = chats.find((c) => (c.participants?.length ?? 0) === 2);
    expect(privateChat).toBeTruthy();
    const aliceEntry =
      privateChat?.participants?.find((p) => p.userId === alice.userId) ??
      (privateChat?.otherParticipant?.userId === alice.userId
        ? privateChat.otherParticipant
        : undefined);
    expect(aliceEntry?.avatar).toBe(TINY_PNG_URI);
  });

  it('stores the GROUP avatar column encrypted and decrypts it in group-info', async () => {
    const created = await app.inject({
      method: 'POST',
      url: '/api/chats/group',
      headers: { authorization: `Bearer ${alice.token}` },
      payload: {
        name: 'At-Rest Avatar Group',
        participants: ['avatar_bob'],
        avatar: TINY_PNG_URI,
      },
    });
    expect(created.statusCode).toBe(200);
    const chatId = created.json().data.chatId as string;

    const row = await prisma.chat.findUnique({
      where: { id: chatId },
      select: { avatar: true },
    });
    expect(row?.avatar).toBeTruthy();
    expect(row?.avatar).not.toBe(TINY_PNG_URI);
    expect(row?.avatar?.startsWith('enc:v1:')).toBe(true);

    const info = await app.inject({
      method: 'GET',
      url: `/api/chats/${chatId}/group-info`,
      headers: { authorization: `Bearer ${alice.token}` },
    });
    expect(info.statusCode).toBe(200);
    expect(info.json().data.avatar).toBe(TINY_PNG_URI);
  });

  it('clearing the avatar removes the encrypted column value entirely', async () => {
    const res = await app.inject({
      method: 'PATCH',
      url: '/api/users/me',
      headers: { authorization: `Bearer ${alice.token}` },
      payload: { avatar: null },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.avatar).toBeUndefined();

    const row = await prisma.user.findUnique({
      where: { id: alice.userId },
      select: { avatar: true },
    });
    expect(row?.avatar).toBeNull();
  });
});
