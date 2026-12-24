/**
 * Key management: WASM state ensure, key counters, prekey batch
 * generation, signed prekey rotation.
 * Extracted from index.ts (RULES.md §1.11).
 */

import {
  persistKyberPreKey,
  persistSignedPreKey,
} from './signal-crypto';
import {
  currentDeviceId,
  currentUserId,
  identityFromStoredBytes,
  identityKeyPair,
  identityStore,
  keyCounters,
  kyberPreKeyStore,
  loadSignalModule,
  localUuid,
  makeAddress,
  preKeyStore,
  requireIdentityKeyPair,
  requireKyberPreKeyStore,
  requirePreKeyStore,
  requireSignedPreKeyStore,
  sessionStore,
  setCurrentDeviceId,
  setCurrentUserId,
  setIdentityKeyPair,
  setIdentityStore,
  setKyberPreKeyStore,
  setLocalAddress,
  setLocalUuid,
  setPreKeyStore,
  setSenderKeyStore,
  setSessionStore,
  setSignalInitialized,
  setSignedPreKeyStore,
  setWasmPreKeysLoaded,
  signedPreKeyStore,
  wasmModule,
  wasmPreKeysLoaded,
} from './signal-runtime';
import * as storage from './storage';
import type {
} from './types';
import * as utils from './utils';

export async function ensureSessionLoaded(remoteUuid: string, remoteDeviceId: number): Promise<void> {
  if (!sessionStore) return;

  const address = makeAddress(remoteUuid, remoteDeviceId);

  // Check WASM-side first.
  let inWasm = false;
  try {
    inWasm = await sessionStore.has_session(address);
  } catch {
    // has_session may throw when the store has no such session
  }
  if (inWasm) return;

  // Fall back to IndexedDB.
  if (!localUuid) return;
  const sessionRecord = await storage.loadSessionRecord(localUuid, remoteUuid, remoteDeviceId);
  if (sessionRecord?.localUuid && sessionRecord.localUuid !== localUuid) {
    await storage.deleteSession(remoteUuid, remoteDeviceId);
    return;
  }
  if (sessionRecord?.record) {
    try {
      await sessionStore.import_session(address, sessionRecord.record);
    } catch {
      // Import may fail if a session was concurrently created.
    }
  }
}

/**
 * Import stored keys into the in-memory WASM stores.
 * Loads PreKeys, SignedPreKeys and KyberPreKeys from IndexedDB. Required
 * for decryption of PreKeyMessage (type 3) to work after a page reload.
 */
export async function ensureKeys(_client?: unknown, _uuid?: string): Promise<void> {
  const preKeyStore = requirePreKeyStore();
  const signedPreKeyStore = requireSignedPreKeyStore();
  const kyberPreKeyStore = requireKyberPreKeyStore();
  const identityKeyPair = requireIdentityKeyPair();
  const uuid = _uuid ?? localUuid;
  if (!uuid) {
    throw new Error('Local UUID required for ensureKeys');
  }

  try {
    // PreKeys
    const preKeys = await storage.loadAllPreKeyRecords(uuid);
    for (const pk of preKeys) {
      try {
        await preKeyStore.import_pre_key(pk.id, pk.record);
      } catch {
        // already imported or invalid; ignore
      }
    }

    // SignedPreKeys
    const signedPreKeys = await storage.loadAllSignedPreKeyRecords(uuid);
    if (signedPreKeys.length === 0) {
      const newSpk = await wasmModule!.generateSignedPreKey(keyCounters.nextSignedPreKeyId, requireIdentityKeyPair(), requireSignedPreKeyStore());
      keyCounters.nextSignedPreKeyId += 1;
      await persistSignedPreKey(newSpk);
    } else {
      for (const spk of signedPreKeys) {
        try {
          await signedPreKeyStore.import_signed_pre_key(spk.id, spk.record);
        } catch {
          // ignore
        }
      }
    }

    // KyberPreKeys
    const kyberPreKeys = await storage.loadAllKyberPreKeyRecords(uuid);
    if (kyberPreKeys.length === 0) {
      const newKpk = await wasmModule!.generateKyberPreKey(keyCounters.nextKyberPreKeyId, identityKeyPair, kyberPreKeyStore);
      keyCounters.nextKyberPreKeyId += 1;
      await persistKyberPreKey(newKpk);
    } else {
      for (const kpk of kyberPreKeys) {
        try {
          await kyberPreKeyStore.import_kyber_pre_key(kpk.id, kpk.record);
        } catch {
          // ignore
        }
      }
    }
  } catch (error) {
    console.error('[Signal] ensureKeys failed:', error);
    throw error;
  }
}

/**
 * Ensure WASM state is ready for decryption (HMR recovery).
 * Restores identity + prekeys from IndexedDB if the in-memory stores
 * were wiped by an HMR reload.
 */
export async function ensureWasmState(): Promise<boolean> {
  if (wasmPreKeysLoaded && identityStore && localUuid) {
    return true;
  }

  const existingState = await storage.loadSignalClientState();
  if (!existingState) return false;

  const userId = existingState.userId || currentUserId;
  if (!userId) return false;

  const existingIdentity = await storage.loadIdentityKey(userId);
  if (!existingIdentity) return false;

  await loadSignalModule();

  if (!identityStore) {
    const publicKey = utils.base64ToUint8Array(existingIdentity.publicKey);
    const privateKey = utils.base64ToUint8Array(existingIdentity.privateKey);
    const registrationId = existingState.registrationId ?? 1;
    const uuidToUse = existingState.localDeviceUuid || '';
    if (!uuidToUse || typeof uuidToUse !== 'string') return false;

    const deviceId = existingState.deviceId || (await storage.getOrCreateDeviceId(true));
    keyCounters.nextPreKeyId = existingState.nextPreKeyId ?? 1;
    keyCounters.nextSignedPreKeyId = existingState.nextSignedPreKeyId ?? 1;
    keyCounters.nextKyberPreKeyId = existingState.nextKyberPreKeyId ?? 1;

    try {
      const W = wasmModule!;
      setIdentityKeyPair(identityFromStoredBytes(publicKey, privateKey));
      setLocalAddress(new W.WasmProtocolAddress(uuidToUse, deviceId));

      setIdentityStore(new W.WasmInMemIdentityKeyStore(requireIdentityKeyPair(), registrationId));
      setSessionStore(new W.WasmInMemSessionStore());
      setPreKeyStore(new W.WasmInMemPreKeyStore());
      setSignedPreKeyStore(new W.WasmInMemSignedPreKeyStore());
      setKyberPreKeyStore(new W.WasmInMemKyberPreKeyStore());
      setSenderKeyStore(new W.WasmInMemSenderKeyStore());

      setCurrentUserId(userId);
      setCurrentDeviceId(deviceId);
      setLocalUuid(uuidToUse);
      setSignalInitialized(true);
    } catch (error) {
      console.error('[Signal] ensureWasmState - Failed to restore state:', error);
      return false;
    }
  }

  if (!localUuid) {
    const storedUuid = await storage.loadLocalDeviceUuid();
    if (!storedUuid) return false;
    setLocalUuid(storedUuid);
  }

  try {
    await ensureKeys();
    setWasmPreKeysLoaded(true);
    return true;
  } catch (error) {
    console.error('[Signal] ensureWasmState - Failed to load PreKeys:', error);
    return false;
  }
}

// ==================== Prekey Manager Helpers (U10 / U11) ====================
//
// These functions back the `usePrekeyManager` hook:
//   - `generatePreKeyBatch(count)`  → U10 (one-time prekey replenishment)
//   - `generateKyberPreKeyBatch(count)` → U10 (PQ one-time prekey replenishment)
//   - `generateNewSignedPreKey()`   → U11 (signed prekey rotation)
//   - `getSignedPreKeyInfo()`       → U11 (read age of the most-recent SPK)
//   - `persistKeyCounters()`        → save keyCounters.nextPreKeyId / keyCounters.nextSignedPreKeyId /
//                                     keyCounters.nextKyberPreKeyId to IndexedDB so the
//                                     incremented counters survive a reload.
//
// All four generators use the same in-memory store singletons and the same
// IndexedDB-backed storage helpers that initial registration uses, so the
// freshly-generated keys are immediately usable by `encryptMessage` /
// `processPreKeyBundle` (they're imported into the WASM stores on the fly
// via `generatePreKeys` / `generateSignedPreKey` / `generateKyberPreKey`).

/**
 * Persist the current `keyCounters.nextPreKeyId` / `keyCounters.nextSignedPreKeyId` /
 * `keyCounters.nextKyberPreKeyId` counters to IndexedDB. Required after every batch
 * generation so the counters survive a page reload — otherwise the next
 * generation would reuse the same IDs and overwrite existing records.
 *
 * Reads the rest of the state (identity, registrationId, deviceId, uuid)
 * from existing storage so the caller doesn't have to provide it.
 */
export async function persistKeyCounters(): Promise<void> {
  if (!identityKeyPair || !localUuid) return;
  try {
    const registration = await storage.loadRegistration();
    await storage.saveSignalClientState({
      userId: currentUserId,
      identityKeyPair: {
        publicKey: identityKeyPair.public_key.serialize(),
        privateKey: identityKeyPair.private_key.serialize(),
      },
      registrationId: registration?.registrationId ?? 1,
      deviceId: currentDeviceId,
      nextPreKeyId: keyCounters.nextPreKeyId,
      nextSignedPreKeyId: keyCounters.nextSignedPreKeyId,
      nextKyberPreKeyId: keyCounters.nextKyberPreKeyId,
      localDeviceUuid: localUuid,
    });
  } catch (err) {
    console.error('[Signal] persistKeyCounters failed:', err);
  }
}

/**
 * Generate a batch of one-time EC PreKeys and persist them to IndexedDB
 * (both the public material and the WASM record). Used by U10
 * (prekey replenishment) when the server-side pool drops below 25%.
 *
 * Returns the public material for each generated key — the caller
 * uploads this array to the server via `/keys/pqxdh/one-time`.
 */
export async function generatePreKeyBatch(
  count: number,
): Promise<{ id: number; publicKey: Uint8Array }[]> {
  if (!preKeyStore || !wasmModule) {
    throw new Error('Signal not initialized');
  }
  if (count <= 0) return [];

  const startId = keyCounters.nextPreKeyId;
  const preKeys = await wasmModule.generatePreKeys(startId, count, preKeyStore);
  keyCounters.nextPreKeyId += count;

  const result: { id: number; publicKey: Uint8Array }[] = [];
  for (const pk of preKeys) {
    if (pk?.id && pk?.public_key) {
      await storage.storePreKey({
        id: pk.id,
        publicKey: utils.uint8ArrayToBase64(pk.public_key),
        record: pk.record ? utils.uint8ArrayToBase64(pk.record) : '',
        createdAt: Date.now(),
      });
      result.push({ id: pk.id, publicKey: pk.public_key });
    }
  }

  await persistKeyCounters();
  return result;
}

/**
 * Generate a batch of one-time PQ (Kyber) PreKeys and persist them to
 * IndexedDB. Used by U10 alongside `generatePreKeyBatch`.
 *
 * Returns public material + signature for each generated key.
 */
export async function generateKyberPreKeyBatch(
  count: number,
): Promise<{ id: number; publicKey: Uint8Array; signature: Uint8Array }[]> {
  if (!kyberPreKeyStore || !wasmModule || !identityKeyPair) {
    throw new Error('Signal not initialized');
  }
  if (count <= 0) return [];

  const result: { id: number; publicKey: Uint8Array; signature: Uint8Array }[] = [];
  for (let i = 0; i < count; i++) {
    const kpk = await wasmModule.generateKyberPreKey(
      keyCounters.nextKyberPreKeyId,
      identityKeyPair,
      kyberPreKeyStore,
    );
    keyCounters.nextKyberPreKeyId += 1;

    if (kpk?.id && kpk?.public_key && localUuid && kpk.record) {
      await storage.storeKyberPreKeyWithRecord(
        localUuid,
        kpk.id,
        kpk.public_key,
        kpk.signature,
        kpk.record,
        Date.now(),
        Date.now(),
      );
      result.push({
        id: kpk.id,
        publicKey: kpk.public_key,
        signature: kpk.signature,
      });
    }
  }

  await persistKeyCounters();
  return result;
}

/**
 * Generate a single new SignedPreKey and persist it to IndexedDB
 * (both the public material + signature and the WASM record).
 *
 * Used by U11 (signed prekey rotation) when the current SPK is older
 * than 30 days. The OLD SPK record is intentionally kept in storage
 * so in-flight PreKey messages encrypted against it can still be
 * decrypted — only the SERVER's view of "current SPK" is updated
 * (via the `publishSignalKeys` API call in the hook).
 */
export async function generateNewSignedPreKey(): Promise<{
  id: number;
  publicKey: Uint8Array;
  signature: Uint8Array;
}> {
  if (!signedPreKeyStore || !wasmModule || !identityKeyPair) {
    throw new Error('Signal not initialized');
  }

  const spk = await wasmModule.generateSignedPreKey(
    keyCounters.nextSignedPreKeyId,
    identityKeyPair,
    signedPreKeyStore,
  );
  keyCounters.nextSignedPreKeyId += 1;

  if (!spk?.id || !spk?.public_key) {
    throw new Error('Failed to generate signed prekey');
  }

  if (localUuid && spk.record) {
    await storage.storeSignedPreKeyWithRecord(
      localUuid,
      spk.id,
      spk.public_key,
      spk.signature,
      spk.record,
      Date.now(),
      Date.now(),
    );
  }

  await persistKeyCounters();
  return {
    id: spk.id,
    publicKey: spk.public_key,
    signature: spk.signature,
  };
}

/**
 * Return the `{ id, createdAt }` of the most-recently-created signed
 * prekey for the current local device, or `null` if no SPK exists in
 * storage. Used by U11 to decide whether the current SPK is older
 * than 30 days and needs rotating.
 *
 * "Most recent" is determined by the `timestamp` field on the
 * DBSignedPreKeyRecord (set at creation time). We don't track which
 * SPK is the "current published" one explicitly — but since rotation
 * always creates a newer one and we publish only the newest, the
 * newest record IS the published one.
 */
export async function getSignedPreKeyInfo(): Promise<{
  id: number;
  createdAt: number;
} | null> {
  if (!localUuid) return null;
  try {
    const records = await storage.loadAllSignedPreKeyRecords(localUuid);
    if (records.length === 0) return null;
    // Newest first.
    records.sort((a, b) => b.timestamp - a.timestamp);
    const newest = records[0];
    if (!newest) return null;
    return { id: newest.id, createdAt: newest.timestamp };
  } catch (err) {
    console.error('[Signal] getSignedPreKeyInfo failed:', err);
    return null;
  }
}
