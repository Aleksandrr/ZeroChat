/**
 * INTEGRATION TESTING — API endpoints against a real PostgreSQL database
 * via fastify.inject() (full HTTP pipeline in-process: hooks, validation,
 * rate limiting, error handler, Prisma queries).
 *
 * Covers: health, auth (register/login/refresh rotation/leak detection/me/
 * sessions), chats lifecycle (private/group/invite), keys publication
 * (device binding rules), devices list.
 *
 * Модерация (participants/roles) — WS participant.*: tests/system/moderation.test.ts.
 * Квота хранилища — сервисный уровень: services/__tests__/storage-quota.test.ts.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execSync } from 'node:child_process';
import { resolve } from 'node:path';

const REPO_ROOT = resolve(__dirname, '../../..');
const DB_NAME = 'zerochat_integration';

// Raise rate limits BEFORE importing the app (options are read at import).
process.env['NODE_ENV'] = 'test';
process.env['RATE_LIMIT_MAX'] = '100000';
process.env['AUTH_RATE_LIMIT_MAX'] = '100000';
process.env['LOGIN_RATE_LIMIT_MAX'] = '100000';
process.env['AUTH_RATE_LIMIT_WINDOW_MS'] = '60000';
// Open registration for the general auth flow below — invite semantics
// (403 gate, timing-safe compare, rotation) live in
// registration-invite.test.ts.
process.env['REGISTRATION_MODE'] = 'open';

let app: Awaited<ReturnType<typeof import('../../server.js').buildServer>>;

/** Fresh 33-byte X25519-shaped public key (server checks length only). */
function fakePubKey(): string {
  const bytes = new Uint8Array(33);
  bytes[0] = 0x05; // libsignal DJB prefix
  crypto.getRandomValues(bytes.subarray(1));
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

beforeAll(async () => {
  // Fresh DB + migrations.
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
});

let aliceToken = '';
let aliceRefresh = '';
let aliceDeviceId = '';
let aliceUserId = '';
let bobToken = '';
let chatId = '';

describe('Health', () => {
  it('GET /api/health returns ok', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: 'ok' });
  });

  // F-6 gating cases (HEALTH_DETAILED_KEY: 404/401/200) live in
  // health-detailed.test.ts — kept there so this file stays under the
  // 500-line rules-check threshold (§1.11).
});

describe('Auth API', () => {
  it('rejects weak passwords on register', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username: 'weakpwd', password: '123' },
    });
    expect(res.statusCode).toBe(400);
  });

  it('registers Alice', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username: 'alice_int', password: 'Sup3rSecret!', displayName: 'Alice' },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.success).toBe(true);
    expect(body.user.username).toBe('alice_int');
    expect(body.data.accessToken).toBeTruthy();
    aliceToken = body.data.accessToken;
    aliceDeviceId = body.data.deviceId;
    aliceUserId = body.user.id;
    // Refresh token set as httpOnly cookie.
    const cookies = [res.headers['set-cookie'] ?? []].flat();
    expect(cookies.some((c: string) => c.startsWith('refreshToken='))).toBe(true);
  });

  it('rejects duplicate username', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username: 'alice_int', password: 'Sup3rSecret!' },
    });
    expect(res.statusCode).toBe(400);
  });

  it('logs in with wrong password → 401', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'alice_int', password: 'WrongPassword1!' },
    });
    expect(res.statusCode).toBe(401);
  });

  // ==================== Per-account login lockout (audit rec. P2) ====================
  // Route-level wiring of utils/login-guard: the lock state is driven
  // directly through recordFailure (no slow progressive-delay sleeps),
  // then the route is asked to enforce it. See utils/__tests__/login-guard
  // for the full state-machine coverage.
  describe('per-account login lockout', () => {
    it('rejects with 429 + Retry-After once the account is locked', async () => {
      const { recordFailure, resetLoginGuardForTests } = await import(
        '../../utils/login-guard.js'
      );
      resetLoginGuardForTests();
      for (let i = 0; i < 5; i++) recordFailure('locktest_user');

      const res = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { username: 'locktest_user', password: 'Whatever1!' },
      });
      expect(res.statusCode).toBe(429);
      expect(res.headers['retry-after']).toBeDefined();
      const body = res.json();
      expect(body.error).toBe('Account temporarily locked');

      resetLoginGuardForTests();
    });

    it('a successful login resets the failure counter (no lock afterwards)', async () => {
      const { recordFailure, checkLock, resetLoginGuardForTests } = await import(
        '../../utils/login-guard.js'
      );
      resetLoginGuardForTests();
      // 4 failures — one below the threshold.
      for (let i = 0; i < 4; i++) recordFailure('alice_int');

      const res = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { username: 'alice_int', password: 'Sup3rSecret!', deviceId: 'locktest-device' },
      });
      expect(res.statusCode).toBe(200);

      // The success path called recordSuccess: alice_int is clean again,
      // so one more failure does not lock the account.
      expect(checkLock('alice_int').locked).toBe(false);
      recordFailure('alice_int');
      expect(checkLock('alice_int').locked).toBe(false);

      resetLoginGuardForTests();
    });
  });

  it('register sanitizes the display name (stored-XSS payload degrades to text)', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        username: 'sanitize_user',
        password: 'Sup3rSecret!',
        displayName: '<img src=x onerror=alert(1)> evil\u200Bname',
      },
    });
    expect(res.statusCode).toBe(200);
    // Angle brackets and zero-width chars stripped, whitespace collapsed.
    expect(res.json().user.displayName).toBe('img src=x onerror=alert(1) evilname');
  });

  it('logs in Bob and returns tokens', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username: 'bob_int', password: 'Sup3rSecret!' },
    });
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'bob_int', password: 'Sup3rSecret!' },
    });
    expect(res.statusCode).toBe(200);
    bobToken = res.json().accessToken;
  });

  it('GET /me returns the current user', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { authorization: `Bearer ${aliceToken}` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().user.username).toBe('alice_int');
  });

  it('GET /me without token → 401', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/auth/me' });
    expect(res.statusCode).toBe(401);
  });

  it('rotates refresh token; reuse of the old token triggers a security alert', async () => {
    // Login again to obtain a fresh refresh token.
    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'alice_int', password: 'Sup3rSecret!', deviceId: aliceDeviceId },
    });
    const cookieHeader = [login.headers['set-cookie'] ?? []].flat().find((c: string) =>
      c.startsWith('refreshToken='),
    );
    aliceRefresh = /refreshToken=([^;]+)/.exec(cookieHeader ?? '')?.[1] ?? '';
    expect(aliceRefresh).toBeTruthy();

    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/refresh',
      headers: { cookie: `refreshToken=${aliceRefresh}` },
    });
    expect(res.statusCode).toBe(200);
    const newAccess = res.json().data.accessToken;
    expect(newAccess).toBeTruthy();
    // New cookie issued (rotation).
    const newCookie = [res.headers['set-cookie'] ?? []].flat().find((c: string) =>
      c.startsWith('refreshToken='),
    );
    expect(/refreshToken=([^;]+)/.exec(newCookie ?? '')?.[1]).not.toBe(aliceRefresh);

    // Reuse of the OLD refresh token → security alert (all sessions revoked).
    const reuse = await app.inject({
      method: 'POST',
      url: '/api/auth/refresh',
      headers: { cookie: `refreshToken=${aliceRefresh}` },
    });
    expect(reuse.statusCode).toBe(401);
  });

  it('lists sessions and revokes a foreign session with 404 (IDOR guard)', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/auth/sessions',
      headers: { authorization: `Bearer ${bobToken}` },
    });
    expect(res.statusCode).toBe(200);
    expect(Array.isArray(res.json().sessions)).toBe(true);

    // Alice tries to revoke a non-existent/foreign session id → 404, not 500.
    const del = await app.inject({
      method: 'DELETE',
      url: '/api/auth/sessions/00000000-0000-0000-0000-000000000000',
      headers: { authorization: `Bearer ${bobToken}` },
    });
    expect([404]).toContain(del.statusCode);
  });
});

describe('Chats API', () => {
  it('creates a private chat with Bob', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/chats',
      headers: { authorization: `Bearer ${aliceToken}` },
      payload: { contactUsername: 'bob_int' },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.success).toBe(true);
    chatId = body.data.chatId;
    expect(body.data.chatType).toBe('PRIVATE');
    expect(body.data.participants.length).toBe(2);
  });

  it('re-creating the private chat returns the same chat (isNew=false)', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/chats',
      headers: { authorization: `Bearer ${aliceToken}` },
      payload: { contactUsername: 'bob_int' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.chatId).toBe(chatId);
  });

  it('denies chat access to non-participants', async () => {
    // Register an outsider and try to read Alice's chat.
    await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username: 'eve_int', password: 'Sup3rSecret!' },
    });
    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'eve_int', password: 'Sup3rSecret!' },
    });
    const eveToken = login.json().accessToken;
    const res = await app.inject({
      method: 'GET',
      url: `/api/chats/${chatId}`,
      headers: { authorization: `Bearer ${eveToken}` },
    });
    expect(res.statusCode).toBe(403);
  });

  // F-8 regression (DAST #28-G): a foreign user probing group-info on a
  // PRIVATE chat must get 403 (participation checked BEFORE the isGroup
  // kind check), not 400 "not a group" — otherwise the kind leaks.
  it('group-info on a private chat hides the chat kind from non-participants', async () => {
    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'eve_int', password: 'Sup3rSecret!' },
    });
    const eveToken = login.json().accessToken;
    const res = await app.inject({
      method: 'GET',
      url: `/api/chats/${chatId}/group-info`,
      headers: { authorization: `Bearer ${eveToken}` },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe('ACCESS_DENIED');
    // A participant of the same private chat sees the kind error (400),
    // not the access error — participation passes, kind check fires.
    const memberRes = await app.inject({
      method: 'GET',
      url: `/api/chats/${chatId}/group-info`,
      headers: { authorization: `Bearer ${aliceToken}` },
    });
    expect(memberRes.statusCode).toBe(400);
    expect(memberRes.json().code).toBe('NOT_A_GROUP');
  });

  // F-7 (DAST #28-G), обновление iter63: REST-роуты sender-key distribute/
  // request вырезаны как мёртвые (живой путь — WS multi_message/SKDM;
  // членство отправителя и получателя проверяется в
  // ws/handler/handlers/multi-device-handlers.ts, см. SECURITY-комментарий).

  it('creates a group chat', async () => {
    const create = await app.inject({
      method: 'POST',
      url: '/api/chats/group',
      headers: { authorization: `Bearer ${aliceToken}` },
      payload: { name: 'Integration Group', participants: ['bob_int'] },
    });
    expect(create.statusCode).toBe(200);
    const group = create.json().data;
    expect(group.chatId).toBeTruthy();
    expect(group.isGroup).toBe(true);
    expect(group.participants.length).toBe(2);
  });

  // Модерация (roles/remove) — живой путь WS participant.*, покрытие:
  // tests/system/moderation.test.ts (REST-трио /participants вырезан в iter63).

  it('marks chat as read via REST', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/chats/${chatId}/read`,
      headers: { authorization: `Bearer ${bobToken}` },
      payload: {},
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().success).toBe(true);
  });

  it('creates an invite link and joins by code', async () => {
    const create = await app.inject({
      method: 'POST',
      url: '/api/chats/group',
      headers: { authorization: `Bearer ${aliceToken}` },
      payload: { name: 'Invite Group', participants: ['bob_int'] },
    });
    const groupId = create.json().data.chatId;
    const invite = await app.inject({
      method: 'POST',
      url: `/api/chats/${groupId}/invite-link`,
      headers: { authorization: `Bearer ${aliceToken}` },
      payload: {},
    });
    expect(invite.statusCode).toBe(200);
    const code = invite.json().data.inviteCode;
    expect(code).toBeTruthy();

    // Bob joins via the code (GET /chats/invite/:code).
    const join = await app.inject({
      method: 'GET',
      url: `/api/chats/invite/${code}`,
      headers: { authorization: `Bearer ${bobToken}` },
    });
    expect([200, 201]).toContain(join.statusCode);
    expect(join.json().success).toBe(true);
  });
});

describe('Keys API', () => {
  it('publishes a prekey bundle for Alice (first device auto-verified)', async () => {
    const { signedKeyMaterial } = await import('./api-test-helpers.js');
    const km = await signedKeyMaterial(aliceUserId, 1);
    const res = await app.inject({
      method: 'POST',
      url: '/api/keys/pqxdh/publish',
      headers: { authorization: `Bearer ${aliceToken}` },
      payload: {
        deviceId: 1,
        registrationId: 1234,
        identityKeyPub: km.identityKeyPub,
        signedPreKey: km.signedPreKey,
        pqLastResortPreKey: km.pqLastResortPreKey,
        ecOneTimePreKeys: [{ id: 1, pub: fakePubKey() }],
        pqOneTimePreKeys: [],
        popSignature: km.popSignature,
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().success).toBe(true);
  });

  it('rejects a publish without a PoP signature (Identity PoP gate)', async () => {
    const { signedKeyMaterial } = await import('./api-test-helpers.js');
    const km = await signedKeyMaterial(aliceUserId, 2);
    const res = await app.inject({
      method: 'POST',
      url: '/api/keys/pqxdh/publish',
      headers: { authorization: `Bearer ${aliceToken}` },
      payload: {
        deviceId: 2,
        registrationId: 1234,
        identityKeyPub: km.identityKeyPub,
        signedPreKey: km.signedPreKey,
      },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe('POP_MISSING');
  });

  it('rejects a malformed (short) identity key', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/keys/pqxdh/publish',
      headers: { authorization: `Bearer ${aliceToken}` },
      payload: {
        deviceId: 2,
        registrationId: 1234,
        identityKeyPub: btoa('short'),
        signedPreKey: { id: 1, pub: fakePubKey(), sig: btoa('x'.repeat(64)) },
      },
    });
    expect(res.statusCode).toBe(400);
  });

  it('fetches the published bundle (one-time prekey consumed atomically)', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/keys/pqxdh/bundle/${aliceUserId}/1`,
      headers: { authorization: `Bearer ${bobToken}` },
    });
    expect(res.statusCode).toBe(200);
    const bundle = res.json().data;
    expect(bundle.identityKeyPub).toBeTruthy();
    expect(bundle.signedPreKey).toBeTruthy();
  });

  it('404 for a bundle of an unknown device', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/keys/pqxdh/bundle/${aliceUserId}/99`,
      headers: { authorization: `Bearer ${bobToken}` },
    });
    expect(res.statusCode).toBe(404);
  });
});

describe('Devices & Storage API', () => {
  it('lists devices for the current user', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/devices',
      headers: { authorization: `Bearer ${aliceToken}` },
    });
    expect(res.statusCode).toBe(200);
    const devices = res.json().devices;
    expect(devices.length).toBeGreaterThan(0);
    expect(devices.some((d: { device_uuid: string }) => d.device_uuid === aliceDeviceId)).toBe(true);
  });
});
