/**
 * Initialization with restore + logout flows.
 * Extracted from index.ts (RULES.md §1.11).
 */

import { ensureKeys } from './signal-keys';
import {
  currentDeviceId,
  decryptionFailures,
  freeAllStores,
  generate_uuid,
  identityFromStoredBytes,
  keyCounters,
  loadSignalModule,
  localUuid,
  requireIdentityKeyPair,
  requireKyberPreKeyStore,
  requirePreKeyStore,
  requireSignedPreKeyStore,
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
  wasmModule,
} from './signal-runtime';
import * as storage from './storage';
import { clearKEKCache } from './storage/keystore';
import type {
  SignalInitializationResult,
  StoredKyberPreKey,
  StoredPreKey,
  StoredSignedPreKey,
} from './types';
import * as utils from './utils';

// ==================== Initialization with Restore ====================

export async function initializeSignalWithRestore(
  userId: string,
  forceNewKeys = false,
): Promise<SignalInitializationResult> {
  try {
    const existingState = await storage.loadSignalClientState();
    const existingIdentity = await storage.loadIdentityKey(userId);

    if (existingState && !forceNewKeys && existingIdentity) {
      await loadSignalModule();

      const publicKey = utils.base64ToUint8Array(existingIdentity.publicKey);
      const privateKey = utils.base64ToUint8Array(existingIdentity.privateKey);
      const registrationId = existingState.registrationId ?? 1;
      const uuidToUse = existingState.localDeviceUuid || '';

      if (!uuidToUse || typeof uuidToUse !== 'string') {
        console.error('[Signal] UUID is invalid, cannot restore state');
        throw new Error('Invalid UUID in stored state');
      }

      const deviceId = await storage.getOrCreateDeviceId(true);

      // Restore offsets from persisted state.
      keyCounters.nextPreKeyId = existingState.nextPreKeyId ?? 1;
      keyCounters.nextSignedPreKeyId = existingState.nextSignedPreKeyId ?? 1;
      keyCounters.nextKyberPreKeyId = existingState.nextKyberPreKeyId ?? 1;

      // Build the WASM-side state from stored bytes.
      const W = wasmModule!;
      const ikp = identityFromStoredBytes(publicKey, privateKey);
      setIdentityKeyPair(ikp);
      setLocalAddress(new W.WasmProtocolAddress(uuidToUse, deviceId));

      setIdentityStore(new W.WasmInMemIdentityKeyStore(ikp, registrationId));
      setSessionStore(new W.WasmInMemSessionStore());
      setPreKeyStore(new W.WasmInMemPreKeyStore());
      setSignedPreKeyStore(new W.WasmInMemSignedPreKeyStore());
      setKyberPreKeyStore(new W.WasmInMemKyberPreKeyStore());
      setSenderKeyStore(new W.WasmInMemSenderKeyStore());

      setCurrentUserId(userId);
      setCurrentDeviceId(deviceId);
      setLocalUuid(uuidToUse);
      setSignalInitialized(true);

      // Import pre-keys from IndexedDB into the in-memory stores.
      await ensureKeys();
      setWasmPreKeysLoaded(true);

      return {
        success: true,
        deviceId: currentDeviceId,
        uuid: localUuid,
      };
    }

    // Fresh registration path.
    await loadSignalModule();
    await storage.initSignalDB();

    setCurrentDeviceId(await storage.getOrCreateDeviceId());
    const storedUuid = await storage.loadLocalDeviceUuid();
    if (storedUuid && typeof storedUuid === 'string') {
      setLocalUuid(storedUuid);
    } else {
      if (storedUuid) {
        await storage.storeLocalDeviceUuid('');
      }
      setLocalUuid(utils.bytesToUuid(generate_uuid()));
      await storage.storeLocalDeviceUuid(localUuid);
    }
    setCurrentUserId(userId);

    const W = wasmModule!;
    const privateKey = W.WasmPrivateKey.generate();
    const publicKey = privateKey.getPublicKey();
    setIdentityKeyPair(new W.WasmIdentityKeyPair(publicKey, privateKey));
    setLocalAddress(new W.WasmProtocolAddress(localUuid, currentDeviceId));

    const registrationId = W.generateRegistrationId();
    setIdentityStore(new W.WasmInMemIdentityKeyStore(requireIdentityKeyPair(), registrationId));
    setSessionStore(new W.WasmInMemSessionStore());
    setPreKeyStore(new W.WasmInMemPreKeyStore());
    setSignedPreKeyStore(new W.WasmInMemSignedPreKeyStore());
    setKyberPreKeyStore(new W.WasmInMemKyberPreKeyStore());
    setSenderKeyStore(new W.WasmInMemSenderKeyStore());
    setSignalInitialized(true);

    keyCounters.nextPreKeyId = 1;
    keyCounters.nextSignedPreKeyId = 1;
    keyCounters.nextKyberPreKeyId = 1;

    await storage.storeIdentityKey(
      userId,
      utils.uint8ArrayToBase64(publicKey.serialize()),
      utils.uint8ArrayToBase64(privateKey.serialize()),
    );

    const preKeysForPublish: StoredPreKey[] = [];
    const preKeys = await W.generatePreKeys(keyCounters.nextPreKeyId, 100, requirePreKeyStore());
    keyCounters.nextPreKeyId += 100;
    for (const pk of preKeys) {
      if (pk.id && pk.public_key) {
        await storage.storePreKey({
          id: pk.id,
          publicKey: utils.uint8ArrayToBase64(pk.public_key),
          record: pk.record ? utils.uint8ArrayToBase64(pk.record) : '',
          createdAt: Date.now(),
        });
        preKeysForPublish.push({
          id: pk.id,
          publicKey: utils.uint8ArrayToBase64(pk.public_key),
          createdAt: Date.now(),
        });
      }
    }

    const signedPreKey = await W.generateSignedPreKey(keyCounters.nextSignedPreKeyId, requireIdentityKeyPair(), requireSignedPreKeyStore());
    keyCounters.nextSignedPreKeyId += 1;
    const signedPreKeyForPublish: StoredSignedPreKey = {
      id: signedPreKey?.id ?? 0,
      publicKey: signedPreKey?.public_key ? utils.uint8ArrayToBase64(signedPreKey.public_key) : '',
      signature: signedPreKey?.signature ? utils.uint8ArrayToBase64(signedPreKey.signature) : '',
      createdAt: Date.now(),
    };
    if (signedPreKey?.id && signedPreKey?.public_key && localUuid) {
      await storage.storeSignedPreKeyWithRecord(
        localUuid,
        signedPreKey.id,
        signedPreKey.public_key,
        signedPreKey.signature,
        signedPreKey.record,
        Date.now(),
        Date.now(),
      );
    }

    const kyberPreKey = await W.generateKyberPreKey(keyCounters.nextKyberPreKeyId, requireIdentityKeyPair(), requireKyberPreKeyStore());
    keyCounters.nextKyberPreKeyId += 1;
    const kyberPreKeyForPublish: StoredKyberPreKey = {
      id: kyberPreKey?.id ?? 0,
      publicKey: kyberPreKey?.public_key ? utils.uint8ArrayToBase64(kyberPreKey.public_key) : '',
      signature: kyberPreKey?.signature ? utils.uint8ArrayToBase64(kyberPreKey.signature) : '',
      createdAt: Date.now(),
    };
    if (kyberPreKey?.id && kyberPreKey?.public_key && localUuid) {
      await storage.storeKyberPreKeyWithRecord(
        localUuid,
        kyberPreKey.id,
        kyberPreKey.public_key,
        kyberPreKey.signature,
        kyberPreKey.record,
        Date.now(),
        Date.now(),
      );
    }

    await storage.saveSignalClientState({
      userId,
      identityKeyPair: {
        publicKey: publicKey.serialize(),
        privateKey: privateKey.serialize(),
      },
      registrationId,
      deviceId: currentDeviceId,
      nextPreKeyId: keyCounters.nextPreKeyId,
      nextSignedPreKeyId: keyCounters.nextSignedPreKeyId,
      nextKyberPreKeyId: keyCounters.nextKyberPreKeyId,
      localDeviceUuid: localUuid,
    });

    setWasmPreKeysLoaded(true);

    return {
      success: true,
      deviceId: currentDeviceId,
      uuid: localUuid,
      keysForPublishing: {
        preKeys: preKeysForPublish,
        signedPreKeys: [signedPreKeyForPublish],
        kyberPreKeys: [kyberPreKeyForPublish],
        identityKey: utils.uint8ArrayToBase64(publicKey.serialize()),
        registrationId,
        deviceId: currentDeviceId,
      },
    };
  } catch (error) {
    console.error('[Signal] Initialization failed:', error);
    return {
      success: false,
      error: String(error),
    };
  }
}

// ==================== Logout Functions ====================

export async function uiLogout(): Promise<void> {
  freeAllStores();
  setSignalInitialized(false);
  setCurrentUserId('');
  setCurrentDeviceId(0);
  setLocalUuid('');
  setIdentityKeyPair(null);
  setLocalAddress(null);
  setWasmPreKeysLoaded(false);
  decryptionFailures.clear();
}

export async function fullLogout(): Promise<void> {
  freeAllStores();
  setSignalInitialized(false);
  setCurrentUserId('');
  setCurrentDeviceId(0);
  setLocalUuid('');
  setIdentityKeyPair(null);
  setLocalAddress(null);
  setWasmPreKeysLoaded(false);
  decryptionFailures.clear();

  await storage.clearAllStores();
  // Drop the in-memory KEK cache so the next login re-loads the KEK
  // from the keystore IndexedDB. We deliberately do NOT delete the
  // keystore DB itself — the persisted KEK must remain so the same
  // device can re-read its wrapped Signal state on next login. If the
  // user clears all browser data for the origin, the keystore DB is
  // wiped alongside the Signal DB and a fresh KEK is generated on next
  // first launch (which is the correct "new device" semantics).
  clearKEKCache();
}
