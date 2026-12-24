/**
 * CSRF ORIGIN CHECK + MULTI-ORIGIN CORS — production-mode integration tests.
 *
 * Reproduces the exact "CSRF origin mismatch" ops pain: a deployment
 * reachable as http://localhost:8080 AND http://192.168.x.x:8080. The
 * allowlist (FRONTEND_URL, comma-separated) must admit both, reject
 * others with a self-describing 403, and /api/health must expose the
 * parsed list so scripts can poll the server ("опрос сервера").
 *
 * This file builds its OWN app instance with NODE_ENV=production (module
 * isolation gives it a fresh module registry, so this does not affect
 * the other suites). No DB rows are touched: allowed requests stop at
 * the login validation preHandler (400), rejected ones at the CSRF
 * hook (403) — DATABASE_URL points at the always-present `postgres` db
 * for the /api/health SELECT 1.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// Production secrets (fail-fast check requires >= 32 chars each).
// NOTE: HMAC_SECRET is deliberately NOT set — it was removed from the
// required list (iter #68) together with the client-side HMAC signing
// flow; the production boot below proves the check no longer demands it.
process.env['NODE_ENV'] = 'production';
process.env['JWT_SECRET'] = 'x'.repeat(48);
process.env['ENCRYPTION_KEY'] = 'y'.repeat(48);
delete process.env['HMAC_SECRET'];
process.env['COOKIE_SECRET'] = 'c'.repeat(48);
process.env['ENCRYPTION_SALT'] = 'a'.repeat(32); // 32 hex chars
// Multi-origin allowlist, exactly what deploy.sh would write.
process.env['FRONTEND_URL'] =
  'http://localhost:8080,http://192.168.1.50:8080';
process.env['DATABASE_URL'] = 'postgresql://postgres@127.0.0.1:5432/postgres';
process.env['RATE_LIMIT_MAX'] = '100000';
process.env['AUTH_RATE_LIMIT_MAX'] = '100000';
process.env['LOGIN_RATE_LIMIT_MAX'] = '100000';
process.env['AUTH_RATE_LIMIT_WINDOW_MS'] = '60000';
process.env['LOG_LEVEL'] = 'silent';

let app: Awaited<ReturnType<typeof import('../../server.js').buildServer>>;

beforeAll(async () => {
  const { buildServer } = await import('../../server.js');
  app = await buildServer();
  await app.ready();
});

afterAll(async () => {
  await app.close();
});

/** POST /api/auth/login with a junk body — 400 means "passed the CSRF gate". */
function postLogin(origin?: string, host?: string) {
  return app.inject({
    method: 'POST',
    url: '/api/auth/login',
    headers: {
      ...(origin !== undefined ? { origin } : {}),
      ...(host !== undefined ? { host } : {}),
      'content-type': 'application/json',
    },
    payload: { username: 'x', password: '' },
  });
}

describe('Health reports the CORS allowlist (server polling)', () => {
  it('GET /api/health returns cors.origins parsed from FRONTEND_URL', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json().cors).toEqual({
      origins: ['http://localhost:8080', 'http://192.168.1.50:8080'],
    });
  });
});

describe('CSRF origin check (state-changing methods)', () => {
  it('allows an explicitly allowlisted origin (localhost)', async () => {
    const res = await postLogin('http://localhost:8080');
    expect(res.statusCode).toBe(400); // passed CSRF, failed validation
  });

  it('allows the second allowlisted origin (LAN IP)', async () => {
    const res = await postLogin('http://192.168.1.50:8080');
    expect(res.statusCode).toBe(400);
  });

  it('rejects an unknown origin with a self-describing 403', async () => {
    const res = await postLogin('http://evil.example');
    expect(res.statusCode).toBe(403);
    const body = res.json();
    expect(body.message).toBe('CSRF origin mismatch');
    expect(body.receivedOrigin).toBe('http://evil.example');
    expect(body.allowedOrigins).toEqual([
      'http://localhost:8080',
      'http://192.168.1.50:8080',
    ]);
  });

  it('allows requests without an Origin header (curl / mobile apps)', async () => {
    const res = await postLogin(undefined);
    expect(res.statusCode).toBe(400);
  });

  it('allows same-origin requests (Origin host == Host header)', async () => {
    const res = await postLogin('http://proxy.internal:8080', 'proxy.internal:8080');
    expect(res.statusCode).toBe(400);
  });
});

describe('CORS headers reflect the allowlist', () => {
  it('reflects an allowed origin with credentials', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/health',
      headers: { origin: 'http://192.168.1.50:8080' },
    });
    expect(res.headers['access-control-allow-origin']).toBe('http://192.168.1.50:8080');
    expect(res.headers['access-control-allow-credentials']).toBe('true');
  });

  it('emits NO CORS headers for a non-allowlisted origin', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/health',
      headers: { origin: 'http://evil.example' },
    });
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });
});
