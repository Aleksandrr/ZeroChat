/**
 * F-6: /api/health/detailed GATING — integration tests.
 *
 * The detailed health endpoint exposes operational internals (heap/CPU,
 * DB latency, environment) and used to be reachable WITHOUT authentication
 * (audit finding F-6, OWASP A02). It is now gated by HEALTH_DETAILED_KEY:
 *
 *   env unset           -> 404 (fail-closed: the endpoint "does not exist")
 *   env set, no header  -> 401
 *   env set, wrong key  -> 401
 *   env set, X-Health-Key matching timing-safely -> 200 + internals
 *
 * This file builds its OWN app instance (module isolation gives it a fresh
 * module registry — same pattern as csrf-origin.test.ts). No DB rows are
 * touched: the 200-case only needs the SELECT 1 of the health probe, so
 * DATABASE_URL points at the always-present `postgres` db.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

process.env['NODE_ENV'] = 'test';
process.env['RATE_LIMIT_MAX'] = '100000';
process.env['DATABASE_URL'] = 'postgresql://postgres@127.0.0.1:5432/postgres';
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

// The gate reads HEALTH_DETAILED_KEY PER REQUEST (rotation without
// restart), so each case manipulates the env directly. The cleanup
// guarantees no leakage between cases.
const DETAILED_KEY = 'test-detailed-health-key-0123456789abcdefABCDEF';

afterEach(() => {
  delete process.env['HEALTH_DETAILED_KEY'];
});

describe('GET /api/health/detailed (F-6 gate)', () => {
  it('without HEALTH_DETAILED_KEY -> 404 (fail-closed default)', async () => {
    delete process.env['HEALTH_DETAILED_KEY'];
    const res = await app.inject({ method: 'GET', url: '/api/health/detailed' });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ status: 'error', message: 'Not Found' });
  });

  it('key configured, no header -> 401', async () => {
    process.env['HEALTH_DETAILED_KEY'] = DETAILED_KEY;
    const res = await app.inject({ method: 'GET', url: '/api/health/detailed' });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toMatchObject({ status: 'error', message: 'Unauthorized' });
  });

  it('key configured, WRONG header value -> 401', async () => {
    process.env['HEALTH_DETAILED_KEY'] = DETAILED_KEY;
    const res = await app.inject({
      method: 'GET',
      url: '/api/health/detailed',
      headers: { 'x-health-key': 'wrong-key-value' },
    });
    expect(res.statusCode).toBe(401);
  });

  it('key configured, CORRECT header -> 200 with internals', async () => {
    process.env['HEALTH_DETAILED_KEY'] = DETAILED_KEY;
    const res = await app.inject({
      method: 'GET',
      url: '/api/health/detailed',
      headers: { 'x-health-key': DETAILED_KEY },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.status).toBe('ok');
    expect(body.services.database).toMatchObject({ status: 'healthy' });
    expect(body.memory).toHaveProperty('rss');
    expect(body.cpu).toBeDefined();
  });

  it('empty-string key behaves as unset (fail-closed) -> 404', async () => {
    process.env['HEALTH_DETAILED_KEY'] = '';
    const res = await app.inject({ method: 'GET', url: '/api/health/detailed' });
    expect(res.statusCode).toBe(404);
  });

  it('basic /api/health stays public while detailed is gated', async () => {
    process.env['HEALTH_DETAILED_KEY'] = DETAILED_KEY;
    const basic = await app.inject({ method: 'GET', url: '/api/health' });
    expect(basic.statusCode).toBe(200);
    expect(basic.json()).toMatchObject({ status: 'ok' });

    const detailed = await app.inject({ method: 'GET', url: '/api/health/detailed' });
    expect(detailed.statusCode).toBe(401);
  });
});
