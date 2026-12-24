/**
 * INTEGRATION — POST /api/calls/token (LiveKit-токены звонков).
 *
 * ВАЖНО (архитектура теста): полный `buildServer()` — синглтон на процесс
 * (module-level Fastify в server.ts), повторный вызов роняет avvio
 * («Root plugin has already booted») при isolate:false. Поэтому тест
 * поднимает МИНИМАЛЬНЫЙ Fastify-инстанс только с callRoutes +
 * rate-limit плагином, а пользователей создаёт напрямую через
 * services/auth.registerUser (без HTTP auth-роутов).
 *
 * Покрывает:
 *   - 401 без JWT, 400 без callId;
 *   - 503 без конфигурации LiveKit (LIVEKIT_* env);
 *   - 200 только для УЧАСТНИКОВ звонка из реестра (caller и recipient),
 *     причём постороннему отвечается тем же 404, что и на несуществующий
 *     звонок (не раскрываем сам факт звонка);
 *   - выданный токен верифицируется apiSecret, комната = call_<callId>,
 *     identity = userId__deviceId, метаданные содержат displayName;
 *   - выдача токена продлевает запись реестра (touchCall).
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execSync } from 'node:child_process';
import { resolve } from 'node:path';
import jwt from 'jsonwebtoken';
import Fastify, { type FastifyInstance } from 'fastify';
import rateLimit from '@fastify/rate-limit';

const REPO_ROOT = resolve(__dirname, '../../..');

// Поднимаем лимиты ДО создания приложения (плагин читает при регистрации).
process.env['NODE_ENV'] = 'test';
process.env['RATE_LIMIT_MAX'] = '100000';
process.env['AUTH_RATE_LIMIT_MAX'] = '100000';
process.env['LOGIN_RATE_LIMIT_MAX'] = '100000';
process.env['AUTH_RATE_LIMIT_WINDOW_MS'] = '60000';

const DB_NAME = 'zerochat_calls_int';
const LK = {
  apiKey: 'integration-key',
  apiSecret: 'integration-secret-0123456789abcdef',
  url: 'ws://127.0.0.1:17880',
};
const ENV_KEYS = ['LIVEKIT_API_KEY', 'LIVEKIT_API_SECRET', 'LIVEKIT_URL'] as const;
const savedEnv: Record<string, string | undefined> = {};

let app: FastifyInstance;

/** Late-bound импорты (после установки env/БД — применимо при isolate:false). */
let registerUserFn: typeof import('../../services/auth.js').registerUser;
let registry: typeof import('../../ws/call-registry.js');

beforeAll(async () => {
  for (const key of ENV_KEYS) {
    savedEnv[key] = process.env[key];
  }
  process.env['LIVEKIT_API_KEY'] = LK.apiKey;
  process.env['LIVEKIT_API_SECRET'] = LK.apiSecret;
  process.env['LIVEKIT_URL'] = LK.url;

  const globalForPrisma = globalThis as unknown as { prisma?: unknown };
  if (!globalForPrisma.prisma) {
    // Prisma-синглтона ещё нет (файл запущен первым/изолированно):
    // готовим собственную БД. Если синглтон есть (порядок в suite) —
    // переиспользуем уже подключённую БД: из неё нужен только users.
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
  }

  const { ensurePrisma } = await import('../../prisma/client.js');
  await ensurePrisma();

  const { callRoutes } = await import('../../routes/calls.js');
  const { registerUser } = await import('../../services/auth.js');
  registry = await import('../../ws/call-registry.js');
  registerUserFn = registerUser;

  app = Fastify();
  // global:false — лимит применяется только к роутам с route-config
  // (наш /calls/token объявляет свой лимит 30/мин).
  await app.register(rateLimit, {
    global: false,
    max: 100000,
    timeWindow: 60_000,
  });
  await app.register(callRoutes, { prefix: '/api' });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = savedEnv[key];
    }
  }
});

const CALL_ID = '11111111-2222-3333-4444-555555555555';

let aliceToken = '';
let aliceUserId = '';
let aliceDeviceId = '';
let bobToken = '';
let bobUserId = '';
let malloryToken = '';

async function makeUser(username: string, displayName: string): Promise<{ token: string; userId: string; deviceId: string }> {
  const result = await registerUserFn(username, 'Sup3rSecret!', displayName);
  return { token: result.tokens.accessToken, userId: result.user.id, deviceId: result.deviceId };
}

beforeAll(async () => {
  const alice = await makeUser(`alice_lk_${Date.now()}`, 'Alice LK');
  aliceToken = alice.token;
  aliceUserId = alice.userId;
  aliceDeviceId = alice.deviceId;

  const bob = await makeUser(`bob_lk_${Date.now()}`, 'Bob LK');
  bobToken = bob.token;
  bobUserId = bob.userId;

  const mallory = await makeUser(`mallory_lk_${Date.now()}`, 'Mallory LK');
  malloryToken = mallory.token;
});

describe('POST /api/calls/token', () => {
  it('401 без токена авторизации', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/calls/token',
      payload: { callId: CALL_ID },
    });
    expect(res.statusCode).toBe(401);
  });

  it('400 без callId', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/calls/token',
      headers: { authorization: `Bearer ${aliceToken}` },
      payload: {},
    });
    expect(res.statusCode).toBe(400);
  });

  it('503 когда LiveKit не сконфигурирован', async () => {
    delete process.env['LIVEKIT_API_KEY'];
    delete process.env['LIVEKIT_API_SECRET'];
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/api/calls/token',
        headers: { authorization: `Bearer ${aliceToken}` },
        payload: { callId: CALL_ID },
      });
      expect(res.statusCode).toBe(503);
      expect(res.json().code).toBe('LIVEKIT_NOT_CONFIGURED');
    } finally {
      process.env['LIVEKIT_API_KEY'] = LK.apiKey;
      process.env['LIVEKIT_API_SECRET'] = LK.apiSecret;
    }
  });

  it('404 на несуществующий звонок', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/calls/token',
      headers: { authorization: `Bearer ${aliceToken}` },
      payload: { callId: '00000000-0000-0000-0000-000000000000' },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json().code).toBe('CALL_NOT_FOUND');
  });

  it('выдаёт токен звонящему (caller), продлевая запись реестра', async () => {
    registry.registerCall(CALL_ID, {
      callerId: aliceUserId,
      recipientId: bobUserId,
      callType: 'video',
      createdAt: Date.now() - 60_000, // «старая» запись
    });

    const res = await app.inject({
      method: 'POST',
      url: '/api/calls/token',
      headers: { authorization: `Bearer ${aliceToken}` },
      payload: { callId: CALL_ID },
    });
    expect(res.statusCode).toBe(200);
    const data = res.json().data;

    // Контракт ответа
    expect(data.url).toBe(LK.url);
    expect(data.roomName).toBe(`call_${CALL_ID.replace(/-/g, '')}`);
    expect(data.identity).toBe(`${aliceUserId}__${aliceDeviceId}`);
    expect(data.callType).toBe('video');

    // Токен верифицируется секретом и скоупится на комнату звонка
    const decoded = jwt.verify(data.token, LK.apiSecret) as Record<string, any>;
    expect(decoded['iss']).toBe(LK.apiKey);
    expect(decoded['sub']).toBe(`${aliceUserId}__${aliceDeviceId}`);
    expect(decoded['name']).toContain('Alice LK');
    expect(decoded['video']['room']).toBe(data.roomName);
    expect(decoded['video']['roomJoin']).toBe(true);
    expect(JSON.parse(decoded['metadata'])).toMatchObject({
      callId: CALL_ID,
      userId: aliceUserId,
      callType: 'video',
    });

    // touchCall: запись реестра «освежена»
    expect(registry.getCall(CALL_ID)!.createdAt).toBeGreaterThan(Date.now() - 5_000);
  });

  it('выдаёт токен принимающему (recipient)', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/calls/token',
      headers: { authorization: `Bearer ${bobToken}` },
      payload: { callId: CALL_ID },
    });
    expect(res.statusCode).toBe(200);
    const decoded = jwt.verify(res.json().data.token, LK.apiSecret) as Record<string, any>;
    expect(decoded['sub']).toContain(bobUserId);
  });

  it('404 постороннему пользователю (факт звонка не раскрывается)', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/calls/token',
      headers: { authorization: `Bearer ${malloryToken}` },
      payload: { callId: CALL_ID },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json().code).toBe('CALL_NOT_FOUND');
  });

  it('404 после завершения звонка (запись удалена из реестра)', async () => {
    registry.removeCall(CALL_ID);

    const res = await app.inject({
      method: 'POST',
      url: '/api/calls/token',
      headers: { authorization: `Bearer ${aliceToken}` },
      payload: { callId: CALL_ID },
    });
    expect(res.statusCode).toBe(404);
  });
});
