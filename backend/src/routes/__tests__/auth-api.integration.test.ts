/**
 * INTEGRATION — health and auth API endpoints (register/login/refresh
 * rotation/leak detection/me/sessions) against a real PostgreSQL
 * database via fastify.inject().
 *
 * Decomposed (RULES.md §1.11) from api.integration.test.ts: chats →
 * chats-api.integration.test.ts, keys/devices/storage →
 * keys-devices.integration.test.ts.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setTestEnv, buildTestApp, type TestApp } from './api-test-helpers.js';

setTestEnv();
let app: TestApp;

beforeAll(async () => {
  app = await buildTestApp('zerochat_integration_auth');
});

afterAll(async () => {
  await app.close();
});

let aliceToken = '';
let aliceRefresh = '';
let aliceDeviceId = '';
let bobToken = '';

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
    // Refresh token set as httpOnly cookie.
    const cookies = [res.headers['set-cookie'] ?? []].flat();
    expect(cookies.some((c: string) => c.startsWith('refreshToken='))).toBe(true);
    // iter66/ZAP: SameSite всегда Lax (деплой same-origin; None был
    // ослаблением без сценария использования) — регрессионная фиксация.
    expect(cookies.some((c: string) => /SameSite=Lax/i.test(c))).toBe(true);
    expect(cookies.some((c: string) => /SameSite=None/i.test(c))).toBe(false);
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
