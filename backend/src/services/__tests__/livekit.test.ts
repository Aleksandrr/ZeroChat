/**
 * UNIT-тесты LiveKit-сервиса (минтинг токенов звонков).
 *
 * Проверяют НЕ сервер LiveKit, а контракты, от которых зависит
 * безопасность звонков:
 *   - имя комнаты детерминировано и sanitized;
 *   - токен подписан apiSecret (HS256), iss = apiKey;
 *   - grants СТРОГО ограничены: одна комната, roomJoin, publish/subscribe,
 *     без roomCreate/roomAdmin/roomRecord;
 *   - identity/метаданные доехали до участника комнаты;
 *   - TTL контролируется (exp-claim).
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import jwt from 'jsonwebtoken';
import {
  createCallToken,
  isLiveKitConfigured,
  liveKitRoomName,
  resolveLiveKitCredentials,
} from '../livekit.js';

const CREDS = {
  apiKey: 'unit-test-key',
  apiSecret: 'unit-test-secret-0123456789abcdef',
  url: 'ws://lk.unit.test:7880',
};

const ENV_KEYS = ['LIVEKIT_API_KEY', 'LIVEKIT_API_SECRET', 'LIVEKIT_URL'] as const;
const savedEnv: Record<string, string | undefined> = {};

beforeAll(() => {
  for (const key of ENV_KEYS) {
    savedEnv[key] = process.env[key];
    delete process.env[key];
  }
});

afterAll(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = savedEnv[key];
    }
  }
});

describe('livekit service — room naming', () => {
  it('liveKitRoomName вырезает недопустимые символы из callId', () => {
    expect(liveKitRoomName('123e4567-e89b-12d3-a456-426614174000'))
      .toBe('call_123e4567e89b12d3a456426614174000');
    expect(liveKitRoomName('we!ird/../id')).toBe('call_weirdid');
    expect(liveKitRoomName('')).toBe('call_');
  });

  it('имена комнат разных звонков не коллидируют', () => {
    expect(liveKitRoomName('aaa-1')).not.toBe(liveKitRoomName('aaa-2'));
  });
});

describe('livekit service — credentials', () => {
  it('resolveLiveKitCredentials → null без env', () => {
    expect(resolveLiveKitCredentials()).toBeNull();
    expect(isLiveKitConfigured()).toBe(false);
  });

  it('resolveLiveKitCredentials читает env в момент вызова + дефолт URL', () => {
    process.env['LIVEKIT_API_KEY'] = 'k1';
    process.env['LIVEKIT_API_SECRET'] = 's1';
    expect(resolveLiveKitCredentials()).toEqual({
      apiKey: 'k1',
      apiSecret: 's1',
      url: 'ws://localhost:7880',
    });
    process.env['LIVEKIT_URL'] = 'wss://livekit.example.com';
    expect(resolveLiveKitCredentials()?.url).toBe('wss://livekit.example.com');
  });

  it('частичная конфигурация (только ключ) → null', () => {
    delete process.env['LIVEKIT_API_SECRET'];
    delete process.env['LIVEKIT_URL'];
    expect(resolveLiveKitCredentials()).toBeNull();
    process.env['LIVEKIT_API_SECRET'] = 's1';
  });
});

describe('livekit service — token minting', () => {
  it('createCallToken: валидный JWT со скоупом на одну комнату', async () => {
    const grant = await createCallToken({
      callId: '123e4567-e89b-12d3-a456-426614174000',
      identity: 'user-1__dev-9',
      userId: 'user-1',
      displayName: 'Carol',
      callType: 'video',
      creds: CREDS,
    });

    // URL пробрасывается клиенту без изменений
    expect(grant.url).toBe(CREDS.url);
    expect(grant.roomName).toBe('call_123e4567e89b12d3a456426614174000');

    const decoded = jwt.verify(grant.token, CREDS.apiSecret) as Record<string, any>;

    // Подпись валидна, issuer — apiKey, identity — sub
    expect(decoded['iss']).toBe(CREDS.apiKey);
    expect(decoded['sub']).toBe('user-1__dev-9');
    expect(decoded['name']).toBe('Carol');

    // Метаданные участника (userId для UI другой стороны).
    // NOTE: в метаданных — исходный callId (с дефисами), имя комнаты — sanitized.
    expect(JSON.parse(decoded['metadata'])).toEqual({
      callId: '123e4567-e89b-12d3-a456-426614174000',
      userId: 'user-1',
      displayName: 'Carol',
      callType: 'video',
    });

    // VIDEO GRANT: строго одна комната, join+publish+subscribe,
    // БЕЗ admin/create/record-привилегий
    const video = decoded['video'] as Record<string, any>;
    expect(video['room']).toBe('call_123e4567e89b12d3a456426614174000');
    expect(video['roomJoin']).toBe(true);
    expect(video['canPublish']).toBe(true);
    expect(video['canSubscribe']).toBe(true);
    expect(video['canPublishData']).toBe(true);
    expect(video['canUpdateOwnMetadata']).toBe(false);
    expect(video['roomCreate']).toBeUndefined();
    expect(video['roomAdmin']).toBeUndefined();
    expect(video['roomRecord']).toBeUndefined();

    // Токен жив ≥ 1 час (дефолт 2 часа)
    const nowSec = Math.floor(Date.now() / 1000);
    expect(decoded['exp']).toBeGreaterThan(nowSec + 3600);

    // Секрет из env не попал в токен
    expect(grant.token).not.toContain(CREDS.apiSecret);
  });

  it('createCallToken: audio-звонок помечается в метаданных', async () => {
    const grant = await createCallToken({
      callId: 'call1',
      identity: 'u2__d1',
      userId: 'u2',
      displayName: 'Dave',
      callType: 'audio',
      creds: CREDS,
    });
    const decoded = jwt.verify(grant.token, CREDS.apiSecret) as Record<string, any>;
    expect(JSON.parse(decoded['metadata']).callType).toBe('audio');
  });

  it('ttlSeconds контролирует exp-claim', async () => {
    const grant = await createCallToken({
      callId: 'call2',
      identity: 'u3__d1',
      userId: 'u3',
      displayName: 'Eve',
      callType: 'audio',
      creds: CREDS,
      ttlSeconds: 60,
    });
    const decoded = jwt.verify(grant.token, CREDS.apiSecret) as Record<string, any>;
    const nowSec = Math.floor(Date.now() / 1000);
    expect(decoded['exp']).toBeLessThanOrEqual(nowSec + 61);
    expect(decoded['exp']).toBeGreaterThan(nowSec);
  });

  it('токен не верифицируется чужим секретом', async () => {
    const grant = await createCallToken({
      callId: 'call3',
      identity: 'u4__d1',
      userId: 'u4',
      displayName: 'Mallory',
      callType: 'audio',
      creds: CREDS,
    });
    expect(() => jwt.verify(grant.token, 'wrong-secret')).toThrow();
  });
});
