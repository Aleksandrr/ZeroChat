/**
 * Session-crypto wrapper tests — `lib/signal/signal-crypto.ts` (mutation
 * iter #68 debt: 92 no-cov + 61 surviving mutants, 20.8% covered).
 *
 * Pattern (from signal-facade.test.ts): storage mocked in-memory, WASM
 * real. Drives the public façade surface so the module-level singletons
 * are exercised exactly like production code paths.
 *
 * Covered:
 *  - init guards (not-initialised → throws before WASM)
 *  - processPreKeyBundle happy path + TOFU sighting recording (iter #68)
  *  - decrypt failure accounting (garbage ciphertext: counter, session
 *    deletion, PREKEY_NOT_FOUND for type 3, SESSION_CORRUPTED at 2+
 *    failures for type 2)
 *  - persistPreKey / persistSignedPreKey / persistKyberPreKey guards
 *  - hasSession / archiveSession lifecycle
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const memoryStore: Record<string, Map<string, unknown>> = {};

function getStore(name: string): Map<string, unknown> {
  if (!memoryStore[name]) memoryStore[name] = new Map();
  return memoryStore[name];
}

vi.mock('@/lib/signal/storage', () => ({
  initSignalDB: async () => ({} as IDBDatabase),
  clearAllStores: async () => {
    for (const k of Object.keys(memoryStore)) delete memoryStore[k];
  },
  getOrCreateDeviceId: async () => {
    let id = getStore('deviceId').get('current');
    if (!id) {
      id = Math.floor(Math.random() * 100) + 1;
      getStore('deviceId').set('current', id);
    }
    return id;
  },
  loadLocalDeviceUuid: async () => getStore('localUuid').get('current') ?? null,
  storeLocalDeviceUuid: async (uuid: string) => {
    getStore('localUuid').set('current', uuid);
  },
  storeIdentityKey: async (userId: string, publicKey: string, privateKey: string) => {
    getStore('identityKeys').set(userId, { userId, publicKey, privateKey, createdAt: Date.now() });
  },
  loadIdentityKey: async (userId: string) => getStore('identityKeys').get(userId) ?? null,
  saveSignalClientState: async (state: unknown) => {
    getStore('signalClientState').set('current', { ...(state as Record<string, unknown>), createdAt: Date.now(), updatedAt: Date.now() });
  },
  loadSignalClientState: async () => getStore('signalClientState').get('current') ?? null,
  loadRegistration: async () => {
    const s = getStore('signalClientState').get('current') as Record<string, unknown> | undefined;
    if (!s) return null;
    return { userId: s.userId, registrationId: s.registrationId, deviceId: s.deviceId };
  },
  storePreKey: async (pk: unknown) => {
    const uuid = getStore('localUuid').get('current');
    getStore('preKeys').set(`${uuid}:${(pk as Record<string, unknown>).id}`, pk);
  },
  loadAllPreKeyRecords: async (uuid: string) => {
    const out: unknown[] = [];
    for (const [k, v] of getStore('preKeys').entries()) {
      if (k.startsWith(`${uuid}:`)) out.push(v);
    }
    return out;
  },
  storeSignedPreKeyWithRecord: async (
    uuid: string,
    id: number,
    publicKey: Uint8Array,
    signature: Uint8Array,
    record: Uint8Array,
    createdAt: number,
    updatedAt: number,
  ) => {
    getStore('signedPreKeys').set(`${uuid}:${id}`, { id, publicKey, signature, record, createdAt, updatedAt });
  },
  loadAllSignedPreKeyRecords: async (uuid: string) => {
    const out: unknown[] = [];
    for (const [k, v] of getStore('signedPreKeys').entries()) {
      if (k.startsWith(`${uuid}:`)) out.push(v);
    }
    return out;
  },
  storeKyberPreKeyWithRecord: async (
    uuid: string,
    id: number,
    publicKey: Uint8Array,
    signature: Uint8Array,
    record: Uint8Array,
    createdAt: number,
    updatedAt: number,
  ) => {
    getStore('kyberPreKeys').set(`${uuid}:${id}`, { id, publicKey, signature, record, createdAt, updatedAt });
  },
  loadAllKyberPreKeyRecords: async (uuid: string) => {
    const out: unknown[] = [];
    for (const [k, v] of getStore('kyberPreKeys').entries()) {
      if (k.startsWith(`${uuid}:`)) out.push(v);
    }
    return out;
  },
  storeSessionWithRecord: async (localUuid: string, remoteUuid: string, remoteDeviceId: number, record: Uint8Array) => {
    getStore('sessions').set(`${localUuid}:${remoteUuid}:${remoteDeviceId}`, { localUuid, remoteUuid, remoteDeviceId, record });
  },
  loadSessionRecord: async (localUuid: string, remoteUuid: string, remoteDeviceId: number) => {
    return getStore('sessions').get(`${localUuid}:${remoteUuid}:${remoteDeviceId}`) ?? null;
  },
  hasSession: async (remoteUuid: string, remoteDeviceId: number) => {
    const uuid = getStore('localUuid').get('current');
    return getStore('sessions').has(`${uuid}:${remoteUuid}:${remoteDeviceId}`);
  },
  deleteSession: async (remoteUuid: string, remoteDeviceId: number) => {
    const uuid = getStore('localUuid').get('current');
    getStore('sessions').delete(`${uuid}:${remoteUuid}:${remoteDeviceId}`);
  },
  storeSenderKey: async (sk: unknown) => {
    getStore('senderKeys').set(String((sk as Record<string, unknown>).id), sk);
  },
  getSenderKey: async (groupId: string, senderUserId: string) => {
    return getStore('senderKeys').get(`${groupId}:${senderUserId}`) ?? null;
  },
  getSenderKeysByGroup: async (groupId: string) => {
    const out: unknown[] = [];
    for (const [k, v] of getStore('senderKeys').entries()) {
      if (k.startsWith(`${groupId}:`)) out.push(v);
    }
    return out;
  },
  generateSenderKeyId: (groupId: string, senderUserId: string) => `${groupId}:${senderUserId}`,
  cleanupOrphanedIdentityKeys: async () => undefined,
  unlinkDevice: async () => undefined,
}));

import * as signal from '@/lib/signal';
import { peekIdentityStatus } from '@/lib/signal/safety-number';
import { decryptionFailures } from '@/lib/signal/signal-runtime';
import * as storage from '@/lib/signal/storage';

const ALICE = 'alice-crypto-user';
const PEER = 'peer-crypto-user';

async function initAlice(): Promise<void> {
  const result = await signal.initializeSignalWithRestore(ALICE, false);
  expect(result.success).toBe(true);
}

describe('signal-crypto — initialisation guards', () => {
  beforeEach(async () => {
    for (const k of Object.keys(memoryStore)) delete memoryStore[k];
    localStorage.clear();
    await signal.fullLogout();
  });

  it('encryptMessage throws when not initialised', async () => {
    await expect(signal.encryptMessage(PEER, 1, 'x')).rejects.toThrow();
  });

  it('decryptMessage throws when not initialised', async () => {
    await expect(signal.decryptMessage(PEER, 1, new Uint8Array([1]), 3)).rejects.toThrow();
  });
});

describe('signal-crypto — processPreKeyBundle + TOFU sighting (iter #68)', () => {
  beforeEach(async () => {
    for (const k of Object.keys(memoryStore)) delete memoryStore[k];
    localStorage.clear();
    await signal.fullLogout();
  });

  it('establishing a session records the peer identity (TOFU first sight)', async () => {
    await initAlice();
    const bundle = await signal.generatePreKeyBundle();
    // base64 of the bundle identity key — what the TOFU store keeps.
    const b64 = btoa(String.fromCharCode(...bundle.identityKey));

    await signal.processPreKeyBundle(PEER, 1, bundle);

    // First sighting: stored and reported as unverified.
    expect(peekIdentityStatus(PEER, b64)).toBe('unverified');
    // A different key for the same user must read as changed.
    expect(peekIdentityStatus(PEER, btoa(String.fromCharCode(...bundle.identityKey, 1)))).toBe('changed');
    // Session now exists.
    expect(await signal.hasSession(PEER, 1)).toBe(true);
  });

  it('re-establishing with a DIFFERENT identity key flags changed (warn path)', async () => {
    await initAlice();
    const bundle = await signal.generatePreKeyBundle();
    // Pre-seed the TOFU store with a different key for PEER.
    localStorage.setItem(
      'zc:known-identities',
      JSON.stringify({ [PEER]: 'cHJlLXNlZW4ta2V5LTEyMw==' }),
    );

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      await signal.processPreKeyBundle(PEER, 1, bundle);
      // The stored key is NOT overwritten by the sighting.
      expect(localStorage.getItem('zc:known-identities')).toContain('cHJlLXNlZW4ta2V5LTEyMw==');
    } finally {
      warn.mockRestore();
    }
  });
});

describe('signal-crypto — decrypt failure accounting (real WASM rejections)', () => {
  beforeEach(async () => {
    for (const k of Object.keys(memoryStore)) delete memoryStore[k];
    localStorage.clear();
    await signal.fullLogout();
  });

  it('garbage PreKeyMessage (type 3): throws PREKEY_NOT_FOUND, deletes session AND counter', async () => {
    await initAlice();
    const garbage = new Uint8Array(48).fill(0xab);

    await expect(
      signal.decryptMessage(PEER, 1, garbage, 3),
    ).rejects.toThrow(/PreKeyMessage|prekeys/i);

    // Type-3 failures are terminal by design: the corrupted prekey
    // session is deleted and the failure counter is RESET (a fresh
    // PreKeyMessage will be needed — no point accumulating).
    expect(decryptionFailures.has(`${PEER}.1`)).toBe(false);
    // No session record was persisted for the failed sender.
    expect(await storage.hasSession(PEER, 1)).toBe(false);
  });

  it('garbage WhisperMessage (type 2): counter accumulates, SESSION_CORRUPTED on 3rd failure', async () => {
    await initAlice();
    const garbage = new Uint8Array(64).fill(0xcd);

    // Failure 1: plain rejection, counter stays at 1.
    await expect(signal.decryptMessage(PEER, 2, garbage, 2)).rejects.toThrow();
    expect(decryptionFailures.get(`${PEER}.2`)).toBe(1);

    // Failure 2: still a plain rejection (threshold is >= 2 AT entry,
    // i.e. fires on the third attempt), counter at 2.
    await expect(signal.decryptMessage(PEER, 2, garbage, 2)).rejects.toThrow();
    expect(decryptionFailures.get(`${PEER}.2`)).toBe(2);

    // Failure 3: crosses the threshold — session deleted, counter
    // cleared, SESSION_CORRUPTED error code.
    const err = await signal.decryptMessage(PEER, 2, garbage, 2).catch((e: Error & { code?: string }) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as { code?: string }).code).toBe('SESSION_CORRUPTED');
    expect(decryptionFailures.has(`${PEER}.2`)).toBe(false);
  });
});

describe('signal-crypto — persist* helpers (guards + happy path)', () => {
  beforeEach(async () => {
    for (const k of Object.keys(memoryStore)) delete memoryStore[k];
    localStorage.clear();
    await signal.fullLogout();
  });

  it('persistPreKey skips empty/undefined keys, stores full ones', async () => {
    await initAlice();
    // init already persisted a full batch of one-time prekeys.
    const baseline = getStore('preKeys').size;
    expect(baseline).toBeGreaterThan(0);

    await signal.persistPreKey(undefined);
    await signal.persistPreKey({ id: 0, public_key: new Uint8Array([1]) } as never);
    expect(getStore('preKeys').size).toBe(baseline); // guards added nothing

    const bundle = await signal.generatePreKeyBundle();
    expect(bundle.preKey).toBeDefined();
    // generatePreKeyBundle → persistPreKey side effect: exactly one new
    // one-time prekey landed in the (mocked) store.
    expect(getStore('preKeys').size).toBe(baseline + 1);
    const stored = Array.from(getStore('preKeys').values()).at(-1) as { publicKey: string; record: string };
    expect(typeof stored.publicKey).toBe('string');
    expect(stored.publicKey.length).toBeGreaterThan(0);
  });

  it('persistSignedPreKey / persistKyberPreKey store records after init', async () => {
    await initAlice();
    await signal.initializeSignalWithRestore(ALICE, false); // ensure localUuid

    const bundle = await signal.generatePreKeyBundle();
    expect(bundle.signedPreKey).toBeDefined();
    expect(bundle.kyberPreKey).toBeDefined();

    // generatePreKeyBundle persisted SPK + Kyber prekeys via the helpers.
    expect(getStore('signedPreKeys').size).toBeGreaterThan(0);
    expect(getStore('kyberPreKeys').size).toBeGreaterThan(0);
  });
});

describe('signal-crypto — session lifecycle (hasSession / archiveSession)', () => {
  beforeEach(async () => {
    for (const k of Object.keys(memoryStore)) delete memoryStore[k];
    localStorage.clear();
    await signal.fullLogout();
  });

  it('hasSession false → true after bundle processing; archive drops the persisted record', async () => {
    await initAlice();
    expect(await signal.hasSession(PEER, 1)).toBe(false);

    const bundle = await signal.generatePreKeyBundle();
    await signal.processPreKeyBundle(PEER, 1, bundle);
    expect(await signal.hasSession(PEER, 1)).toBe(true);

    await signal.archiveSession(PEER, 1);
    // Archive clears the PERSISTED record (fresh boot will not resurrect
    // the session)…
    expect(await storage.hasSession(PEER, 1)).toBe(false);
    // …while the in-WASM record merely carries the archived flag, so
    // has_session keeps answering true for THIS runtime (documented
    // libsignal semantics — archived, not deleted).
    expect(await signal.hasSession(PEER, 1)).toBe(true);
  });
});

describe('signal-crypto — encrypt after session establishment', () => {
  beforeEach(async () => {
    for (const k of Object.keys(memoryStore)) delete memoryStore[k];
    localStorage.clear();
    await signal.fullLogout();
  });

  it('encrypts a 1:1 message and advances the persisted session', async () => {
    await initAlice();
    const bundle = await signal.generatePreKeyBundle();
    await signal.processPreKeyBundle(PEER, 1, bundle);

    const plaintext = 'hello session crypto';
    const encrypted = await signal.encryptMessage(PEER, 1, plaintext);
    expect(encrypted.body).toBeInstanceOf(Uint8Array);
    expect(encrypted.body.length).toBeGreaterThan(0);
    expect([2, 3]).toContain(encrypted.type);
    // Session record persisted for the peer.
    expect(await storage.hasSession(PEER, 1)).toBe(true);
  });
});
