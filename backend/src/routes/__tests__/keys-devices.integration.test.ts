/**
 * INTEGRATION — keys publication (device binding rules), devices list
 * and storage quota against a real PostgreSQL database.
 * Extracted from api.integration.test.ts (RULES.md §1.11).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setTestEnv, buildTestApp, registerUser, fakePubKey, signedKeyMaterial, type TestApp, type TestUser } from './api-test-helpers.js';

setTestEnv();
let app: TestApp;
let alice: TestUser;
let bob: TestUser;

beforeAll(async () => {
  app = await buildTestApp('zerochat_integration_keys');
  // Register (not login): /keys publish enforces JWT deviceId === payload
  // deviceId, and the register response carries the first device (id 1).
  alice = await registerUser(app, 'alice_int');
  bob = await registerUser(app, 'bob_int');
});

afterAll(async () => {
  await app.close();
});

let aliceToken = '';
let bobToken = '';
let aliceDeviceId = '';
let aliceUserId = '';

beforeAll(() => {
  aliceToken = alice.token;
  bobToken = bob.token;
  aliceDeviceId = alice.deviceId;
  aliceUserId = alice.userId;
});

describe('Keys API', () => {
  it('publishes a prekey bundle for Alice (first device auto-verified)', async () => {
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

  // ==================== Identity PoP (feature 2026-12-23) ====================
  // The gate: without a valid XEdDSA proof-of-possession the server must
  // refuse to register key material — otherwise a malicious user could
  // publish an identity key they do not control (black-hole DoS + TOFU
  // poisoning for peers who fetched the fake bundle).
  describe('Identity proof-of-possession', () => {
    it('rejects a publish without popSignature (403 POP_MISSING)', async () => {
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
          // popSignature deliberately omitted
        },
      });
      expect(res.statusCode).toBe(403);
      expect(res.json().code).toBe('POP_MISSING');
    });

    it('rejects a publish with a tampered popSignature (403 POP_INVALID)', async () => {
      const km = await signedKeyMaterial(aliceUserId, 1);
      const raw = Buffer.from(km.popSignature, 'base64');
      raw[0] = (raw[0] ?? 0) ^ 0xff;
      const res = await app.inject({
        method: 'POST',
        url: '/api/keys/pqxdh/publish',
        headers: { authorization: `Bearer ${aliceToken}` },
        payload: {
          deviceId: 1,
          registrationId: 1234,
          identityKeyPub: km.identityKeyPub,
          signedPreKey: km.signedPreKey,
          popSignature: Buffer.from(raw).toString('base64'),
        },
      });
      expect(res.statusCode).toBe(403);
      expect(res.json().code).toBe('POP_INVALID');
    });

    it('rejects a PoP signature bound to a different user (403 POP_INVALID)', async () => {
      // Valid signature over a challenge for Bob — replaying it for Alice
      // must fail: the challenge binds the userId.
      const kmBob = await signedKeyMaterial(bob.userId, 1);
      const res = await app.inject({
        method: 'POST',
        url: '/api/keys/pqxdh/publish',
        headers: { authorization: `Bearer ${aliceToken}` },
        payload: {
          deviceId: 1,
          registrationId: 1234,
          identityKeyPub: kmBob.identityKeyPub,
          signedPreKey: kmBob.signedPreKey,
          popSignature: kmBob.popSignature,
        },
      });
      expect(res.statusCode).toBe(403);
      expect(res.json().code).toBe('POP_INVALID');
    });

    it('rejects garbage SPK signature even with valid PoP (403 SPK_SIGNATURE_INVALID)', async () => {
      const km = await signedKeyMaterial(aliceUserId, 1);
      const res = await app.inject({
        method: 'POST',
        url: '/api/keys/pqxdh/publish',
        headers: { authorization: `Bearer ${aliceToken}` },
        payload: {
          deviceId: 1,
          registrationId: 1234,
          identityKeyPub: km.identityKeyPub,
          // Same SPK pub the PoP was signed over, but a garbage signature:
          // the PoP check passes, the SPK signature check must fail.
          signedPreKey: { id: 1, pub: km.signedPreKey.pub, sig: btoa('x'.repeat(64)) },
          popSignature: km.popSignature,
        },
      });
      expect(res.statusCode).toBe(403);
      expect(res.json().code).toBe('SPK_SIGNATURE_INVALID');
    });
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

  // iter66/ZAP (A10-фикс): невалидируемые path-параметры обязаны давать
  // 4xx, не 500. Раньше parseInt("999…") → 1e21 валил Prisma-валидацию
  // Int32-колонки signalDeviceId → 500 с потерей деталей в логах.
  describe('4xx contract for junk device path params', () => {
    const JUNK_IDS = [
      'not-a-number',
      '999999999999999999999', // вне Int32 — исторически давало 500
      '-7',
      '1.5',
      '0x10',
      encodeURIComponent('../../etc/passwd'),
    ];

    it.each(JUNK_IDS)('GET bundle rejects deviceId=%s with 404', async (junk) => {
      const res = await app.inject({
        method: 'GET',
        url: `/api/keys/pqxdh/bundle/${aliceUserId}/${junk}`,
        headers: { authorization: `Bearer ${bobToken}` },
      });
      expect([400, 404]).toContain(res.statusCode);
    });

    it.each(JUNK_IDS)('POST publish rejects deviceId=%s with 400', async (junk) => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/keys/pqxdh/publish',
        headers: { authorization: `Bearer ${aliceToken}` },
        payload: {
          deviceId: junk,
          registrationId: 1234,
          identityKeyPub: fakePubKey(),
          signedPreKey: { id: 1, pub: fakePubKey(), sig: btoa('x'.repeat(64)) },
        },
      });
      expect(res.statusCode).toBe(400);
    });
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

  // The storage-quota endpoint (GET /api/storage/quota) was removed in
  // 2.0.0 build 3: the server is a media RELAY, quotas live on the
  // devices. Relay-buffer accounting is covered service-level by
  // media.integration.test.ts ("Relay buffer accounting").
});
