/**
 * SKDM (SenderKey distribution message) module tests — the group-E2EE key
 * distribution path (mutation iter #68 debt: signal-skdm.ts had 68 mutants
 * at 0% coverage).
 *
 * Pattern (from signal-facade.test.ts): storage layer is mocked with
 * in-memory maps, WASM is real. The façade uses module-level singletons,
 * so multi-user flows alternate via uiLogout()/re-init — storage mock
 * persists across logout by design.
 *
 * Covered behaviour:
 *  - guard: not-initialised → throws before touching WASM
 *  - create: happy path (echoes distributionId, non-empty SKDM bytes),
 *    idempotent second create, error path → null
 *  - process: real cross-user SKDM processing (Bob processes Alice's
 *    SKDM → true + persisted base64 state), garbage SKDM → false
 *  - export: happy path, missing-key path (init + null), error → null
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const memoryStore: Record<string, Map<string, unknown>> = {};

function getStore(name: string): Map<string, unknown> {
  if (!memoryStore[name]) memoryStore[name] = new Map();
  return memoryStore[name];
}

/** Flip to make the mocked storage throw once (error-path tests). */
let failSenderKeyOps = false;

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
  // Sender keys — the surface signal-skdm.ts actually uses.
  storeSenderKey: async (sk: unknown) => {
    getStore('senderKeys').set(String((sk as Record<string, unknown>).id), sk);
  },
  getSenderKey: async (groupId: string, senderUserId: string) => {
    if (failSenderKeyOps) {
      failSenderKeyOps = false;
      throw new Error('storage failure (test)');
    }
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

// Import AFTER the mock is registered.
import * as signal from '@/lib/signal';
import * as storage from '@/lib/signal/storage';

const ALICE = 'alice-skdm-user';
const BOB = 'bob-skdm-user';
const GROUP = 'ckskdm-group-1';

describe('signal-skdm — createSenderKeyDistribution', () => {
  beforeEach(async () => {
    for (const k of Object.keys(memoryStore)) delete memoryStore[k];
    failSenderKeyOps = false;
    await signal.fullLogout();
  });

  it('throws when the client is not initialised', async () => {
    await expect(
      signal.createSenderKeyDistribution(GROUP, ALICE, BOB, 1),
    ).rejects.toThrow('SignalClient not initialized');
  });

  it('creates an SKDM: echoes the groupId as distributionId, non-empty bytes', async () => {
    await signal.initializeSignalWithRestore(ALICE, false);
    const result = await signal.createSenderKeyDistribution(GROUP, ALICE, BOB, 1);
    expect(result).not.toBeNull();
    expect(result!.distributionId).toBe(GROUP);
    expect(result!.message).toBeInstanceOf(Uint8Array);
    expect(result!.message.length).toBeGreaterThan(0);
  });

  it('second create is idempotent and does not re-initialise the chain', async () => {
    await signal.initializeSignalWithRestore(ALICE, false);
    const first = await signal.createSenderKeyDistribution(GROUP, ALICE, BOB, 1);
    const second = await signal.createSenderKeyDistribution(GROUP, ALICE, BOB, 1);
    expect(second).not.toBeNull();
    expect(second!.distributionId).toBe(GROUP);
    // Same distribution → deterministic chain: SKDM bytes must be stable
    // for the same (group, sender) pair within one chain epoch.
    expect(Array.from(second!.message)).toEqual(Array.from(first!.message));
  });

  it('returns null (not throw) when the storage layer fails', async () => {
    await signal.initializeSignalWithRestore(ALICE, false);
    failSenderKeyOps = true;
    const result = await signal.createSenderKeyDistribution(GROUP, ALICE, BOB, 1);
    expect(result).toBeNull();
  });
});

describe('signal-skdm — processSenderKeyDistribution (cross-user)', () => {
  beforeEach(async () => {
    for (const k of Object.keys(memoryStore)) delete memoryStore[k];
    failSenderKeyOps = false;
    await signal.fullLogout();
  });

  it('Bob processes Alice\'s SKDM: true + persisted base64 state under (group, alice)', async () => {
    // Alice mints her sender key + SKDM.
    await signal.initializeSignalWithRestore(ALICE, false);
    const aliceSkdm = await signal.createSenderKeyDistribution(GROUP, ALICE, BOB, 1);
    expect(aliceSkdm).not.toBeNull();

    // Switch to Bob (in-memory WASM state resets, storage mock persists).
    await signal.uiLogout();
    const bobInit = await signal.initializeSignalWithRestore(BOB, false);
    expect(bobInit.success).toBe(true);

    const ok = await signal.processSenderKeyDistribution(GROUP, ALICE, 1, aliceSkdm!.message);
    expect(ok).toBe(true);

    // The processed state is persisted for (group, Alice) as base64.
    const record = await storage.getSenderKey(GROUP, ALICE);
    expect(record).not.toBeNull();
    const state = (record as { senderKeyState: string }).senderKeyState;
    expect(typeof state).toBe('string');
    expect(state.length).toBeGreaterThan(0);
    // Valid base64 of non-trivial bytes.
    const decoded = Uint8Array.from(atob(state), (c) => c.charCodeAt(0));
    expect(decoded.length).toBeGreaterThan(16);
  });

  it('garbage SKDM bytes → false (real WASM rejection, no mocks)', async () => {
    await signal.initializeSignalWithRestore(BOB, false);
    const ok = await signal.processSenderKeyDistribution(
      GROUP,
      'carol-skdm-user',
      1,
      new Uint8Array([1, 2, 3, 4]),
    );
    expect(ok).toBe(false);
    // Nothing was persisted for the failed sender.
    expect(await storage.getSenderKey(GROUP, 'carol-skdm-user')).toBeNull();
  });
});

describe('signal-skdm — exportSenderKeyDistribution', () => {
  beforeEach(async () => {
    for (const k of Object.keys(memoryStore)) delete memoryStore[k];
    failSenderKeyOps = false;
    await signal.fullLogout();
  });

  it('exports the own chain: distributionId echoes, bytes non-empty, keyId numeric', async () => {
    await signal.initializeSignalWithRestore(ALICE, false);
    await signal.createSenderKeyDistribution(GROUP, ALICE, BOB, 1);

    const exported = await signal.exportSenderKeyDistribution(GROUP);
    expect(exported).not.toBeNull();
    expect(exported!.distributionId).toBe(GROUP);
    expect(exported!.senderKeyBytes).toBeInstanceOf(Uint8Array);
    expect(exported!.senderKeyBytes.length).toBeGreaterThan(0);
    expect(typeof exported!.senderKeyId).toBe('number');
  });

  it('group without a stored key: initialises the chain, returns null (documented)', async () => {
    await signal.initializeSignalWithRestore(ALICE, false);
    const exported = await signal.exportSenderKeyDistribution('ckskdm-group-untouched');
    expect(exported).toBeNull();
    // Side effect: the chain was just minted, so a subsequent export works.
    const second = await signal.exportSenderKeyDistribution('ckskdm-group-untouched');
    expect(second).not.toBeNull();
  });

  it('returns null (not throw) when the storage layer fails', async () => {
    await signal.initializeSignalWithRestore(ALICE, false);
    await signal.createSenderKeyDistribution(GROUP, ALICE, BOB, 1);
    failSenderKeyOps = true;
    const exported = await signal.exportSenderKeyDistribution(GROUP);
    expect(exported).toBeNull();
  });
});

describe('signal-skdm — full group round-trip through the facade', () => {
  beforeEach(async () => {
    for (const k of Object.keys(memoryStore)) delete memoryStore[k];
    failSenderKeyOps = false;
    await signal.fullLogout();
  });

  it('Alice encrypts a group message; Bob (after SKDM) decrypts it', async () => {
    // ---- Alice: mint chain + SKDM, encrypt a group message.
    await signal.initializeSignalWithRestore(ALICE, false);
    const skdm = await signal.createSenderKeyDistribution(GROUP, ALICE, BOB, 1);
    expect(skdm).not.toBeNull();

    const plaintext = 'group hello from alice';
    const encrypted = await signal.encryptGroupMessage(GROUP, plaintext);
    expect(encrypted).toBeDefined();
    expect(encrypted.body).toBeInstanceOf(Uint8Array);
    expect(encrypted.body.length).toBeGreaterThan(0);

    // ---- Bob: process Alice's SKDM, then decrypt her group message.
    await signal.uiLogout();
    await signal.initializeSignalWithRestore(BOB, false);
    const processed = await signal.processSenderKeyDistribution(GROUP, ALICE, 1, skdm!.message);
    expect(processed).toBe(true);

    const decrypted = await signal.decryptGroupMessage(GROUP, ALICE, 1, encrypted.body, encrypted.type);
    expect(decrypted).toBe(plaintext);
  });
});

// Keep vi import referenced for future spy usage and type-checking parity.
void vi;
