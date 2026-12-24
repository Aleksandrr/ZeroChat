/**
 * 1:1 encryption standalone API: encrypt/decrypt, prekey bundle
 * processing/generation, session queries.
 * Extracted from index.ts (RULES.md §1.11).
 */
import type * as SignalWasm from '@getmaapp/signal-wasm';

import { recordIdentitySighting } from './safety-number';
import {
  ensureSessionLoaded,
  ensureWasmState,
} from './signal-keys';
import {
  currentDeviceId,
  currentUserId,
  decryptionFailures,
  identityStore,
  keyCounters,
  localUuid,
  makeAddress,
  markSessionRecovery,
  operationQueue,
  plaintextOf,
  requireIdentityKeyPair,
  requireIdentityStore,
  requireKyberPreKeyStore,
  requireLocalAddress,
  requirePreKeyStore,
  requireSessionStore,
  requireSignedPreKeyStore,
  saveSession,
  sessionStore,
  wasmModule,
} from './signal-runtime';
import * as storage from './storage';
import type {
  EncryptedMessage,
  PreKeyBundle,
} from './types';
import * as utils from './utils';

// ==================== Encryption Standalone Functions ====================

export async function encryptMessage(
  recipientId: string,
  recipientDeviceId: number,
  plaintext: Uint8Array | string,
): Promise<EncryptedMessage> {
  const localAddress = requireLocalAddress();
  return operationQueue.enqueue(async () => {
    if (!sessionStore || !identityStore) {
      throw new Error('SignalClient not initialized');
    }
    const wasmReady = await ensureWasmState();
    if (!wasmReady) {
      throw new Error('Signal WASM state not ready - reinitialization required');
    }

    const messageBytes = typeof plaintext === 'string' ? new TextEncoder().encode(plaintext) : plaintext;

    await ensureSessionLoaded(recipientId, recipientDeviceId);

    const recipientAddress = makeAddress(recipientId, recipientDeviceId);
    const result = await wasmModule!.encryptMessage(
      messageBytes,
      recipientAddress,
      localAddress,
      sessionStore,
      identityStore,
    );

    await saveSession(recipientId, recipientDeviceId);

    return {
      type: result?.message_type ?? 1,
      body: result?.body,
      senderUserId: currentUserId,
      senderDeviceId: currentDeviceId,
    };
  });
}

export async function decryptMessage(
  senderId: string,
  senderDeviceId: number,
  message: Uint8Array,
  messageType?: number,
): Promise<{ body: Uint8Array; type: number }> {
  const localAddress = requireLocalAddress();
  const preKeyStore = requirePreKeyStore();
  const signedPreKeyStore = requireSignedPreKeyStore();
  const kyberPreKeyStore = requireKyberPreKeyStore();
  return operationQueue.enqueue(async () => {
    if (!sessionStore || !identityStore) {
      throw new Error('SignalClient not initialized');
    }
    const wasmReady = await ensureWasmState();
    if (!wasmReady) {
      throw new Error('Signal WASM state not ready - reinitialization required');
    }

    const senderAddress = makeAddress(senderId, senderDeviceId);
    const type = messageType ?? 3;

    if (type === 2) {
      await ensureSessionLoaded(senderId, senderDeviceId);
    } else if (type === 3) {
      let hasExisting = false;
      try {
        hasExisting = await sessionStore.has_session(senderAddress);
      } catch {
        // no session — has_session may throw, treat as absent
      }
      if (hasExisting) {
        try {
          await sessionStore.archive_session(senderAddress);
        } catch {
          // best-effort
        }
      }
    }

    const key = `${senderId}.${senderDeviceId}`;
    const currentFailures = decryptionFailures.get(key) ?? 0;

    try {
      const decrypted = await wasmModule!.decryptMessage(
        message,
        type,
        senderAddress,
        localAddress,
        sessionStore,
        identityStore,
        preKeyStore,
        signedPreKeyStore,
        kyberPreKeyStore,
      );

      decryptionFailures.delete(key);
      await saveSession(senderId, senderDeviceId);

      return { body: plaintextOf(decrypted), type };
    } catch (error) {
      console.error(`[Signal] Decryption failed for ${senderId}.${senderDeviceId}:`, error);
      decryptionFailures.set(key, currentFailures + 1);

      if (type === 2 && currentFailures >= 2) {
        await storage.deleteSession(senderId, senderDeviceId);
        decryptionFailures.delete(key);
        const sessionError = new Error('Session corrupted - new PreKeyMessage required');
        markSessionRecovery(sessionError, 'SESSION_CORRUPTED');
        throw sessionError;
      }

      if (type === 3) {
        await storage.deleteSession(senderId, senderDeviceId);
        decryptionFailures.delete(key);
        const preKeyError = new Error('Cannot decrypt PreKeyMessage: prekeys not found in WASM');
        markSessionRecovery(preKeyError, 'PREKEY_NOT_FOUND');
        throw preKeyError;
      }

      throw error;
    }
  });
}

export async function processPreKeyBundle(
  recipientId: string,
  recipientDeviceId: number,
  bundle: PreKeyBundle,
): Promise<void> {
  const sessionStore = requireSessionStore();
  const identityStore = requireIdentityStore();
  const localAddress = requireLocalAddress();

  return operationQueue.enqueue(async () => {
    const W = wasmModule!;
    const recipientAddress = new W.WasmProtocolAddress(recipientId, recipientDeviceId);
    const identityKey = W.WasmPublicKey.deserialize(bundle.identityKey);
    const signedPreKey = W.WasmPublicKey.deserialize(bundle.signedPreKey);

    await W.processPreKeyBundle(
      recipientAddress,
      localAddress,
      bundle.registrationId,
      identityKey,
      bundle.signedPreKeyId,
      signedPreKey,
      bundle.signedPreKeySignature,
      bundle.preKeyId ?? undefined,
      bundle.preKey ?? undefined,
      bundle.kyberPreKeyId ?? 0,
      bundle.kyberPreKey ?? new Uint8Array(0),
      bundle.kyberPreKeySignature ?? new Uint8Array(0),
      sessionStore,
      identityStore,
    );

    await saveSession(recipientId, recipientDeviceId);

    // TOFU (iter #68): record the peer's identity key at session
    // establishment — the single choke point every session-setup path
    // (chats, on-demand recovery, calls, sync) funnels through. The key
    // was just trusted by `W.processPreKeyBundle`; a future mismatch
    // against this first sighting surfaces as 'changed' (safety numbers
    // UI + incoming-message warning). Self-devices are skipped: the
    // trust model is about OTHER users.
    if (recipientId !== localUuid) {
      const status = recordIdentitySighting(
        recipientId,
        utils.uint8ArrayToBase64(bundle.identityKey),
      );
      if (status === 'changed') {
        console.warn(
          `[Signal] TOFU: identity key for ${recipientId} differs from the first-seen one — possible reinstall or MITM; compare safety numbers`,
        );
      }
    }
  });
}

export async function generatePreKeyBundle(
  _preKeyId?: number,
  _signedPreKeyId?: number,
  _kyberPreKeyId?: number,
): Promise<PreKeyBundle> {
  // In v0.2.x the IDs are owned by us (keyCounters.nextPreKeyId / keyCounters.nextSignedPreKeyId /
  // keyCounters.nextKyberPreKeyId counters). The legacy args are kept for
  // backwards-compat with callers but ignored.
  void _preKeyId;
  void _signedPreKeyId;
  void _kyberPreKeyId;

  const identityKeyPair = requireIdentityKeyPair();
  const preKeyStore = requirePreKeyStore();
  const signedPreKeyStore = requireSignedPreKeyStore();
  const kyberPreKeyStore = requireKyberPreKeyStore();

  const W = wasmModule!;
  const identityKeyPub = identityKeyPair.public_key.serialize();
  const registration = await storage.loadRegistration();
  const registrationId = registration?.registrationId ?? 1;

  const preKeys = await W.generatePreKeys(keyCounters.nextPreKeyId, 1, preKeyStore);
  keyCounters.nextPreKeyId += 1;
  const preKey = preKeys[0];
  await persistPreKey(preKey);

  const signedPreKey = await W.generateSignedPreKey(keyCounters.nextSignedPreKeyId, identityKeyPair, signedPreKeyStore);
  keyCounters.nextSignedPreKeyId += 1;
  await persistSignedPreKey(signedPreKey);

  const kyberPreKey = await W.generateKyberPreKey(keyCounters.nextKyberPreKeyId, identityKeyPair, kyberPreKeyStore);
  keyCounters.nextKyberPreKeyId += 1;
  await persistKyberPreKey(kyberPreKey);

  return {
    registrationId,
    deviceId: currentDeviceId,
    identityKey: identityKeyPub,
    preKeyId: preKey?.id,
    preKey: preKey?.public_key,
    signedPreKeyId: signedPreKey?.id,
    signedPreKey: signedPreKey?.public_key,
    signedPreKeySignature: signedPreKey?.signature,
    kyberPreKeyId: kyberPreKey?.id,
    kyberPreKey: kyberPreKey?.public_key,
    kyberPreKeySignature: kyberPreKey?.signature,
  };
}

export async function persistPreKey(pk: SignalWasm.WasmPreKey | undefined): Promise<void> {
  if (!pk?.id || !pk?.public_key) return;
  await storage.storePreKey({
    id: pk.id,
    publicKey: utils.uint8ArrayToBase64(pk.public_key),
    record: pk.record ? utils.uint8ArrayToBase64(pk.record) : '',
    createdAt: Date.now(),
  });
}

export async function persistSignedPreKey(spk: SignalWasm.WasmSignedPreKey): Promise<void> {
  if (!spk?.id || !spk?.public_key || !localUuid || !spk.record) return;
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

export async function persistKyberPreKey(kpk: SignalWasm.WasmKyberPreKey): Promise<void> {
  if (!kpk?.id || !kpk?.public_key || !localUuid || !kpk.record) return;
  await storage.storeKyberPreKeyWithRecord(
    localUuid,
    kpk.id,
    kpk.public_key,
    kpk.signature,
    kpk.record,
    Date.now(),
    Date.now(),
  );
}

// ==================== Session Functions ====================

export async function archiveSession(
  remoteUuid: string,
  remoteDeviceId: number,
): Promise<void> {
  if (!sessionStore) {
    throw new Error('SignalClient not initialized');
  }
  const address = makeAddress(remoteUuid, remoteDeviceId);
  try {
    await sessionStore.archive_session(address);
  } catch {
    // best-effort
  }
  await storage.deleteSession(remoteUuid, remoteDeviceId);
}

export async function hasSession(
  remoteUuid: string,
  remoteDeviceId: number,
): Promise<boolean> {
  if (!sessionStore) return false;

  try {
    const address = makeAddress(remoteUuid, remoteDeviceId);
    const inWasm = await sessionStore.has_session(address);
    if (inWasm) return true;
    if (localUuid) {
      const sessionRecord = await storage.loadSessionRecord(localUuid, remoteUuid, remoteDeviceId);
      if (sessionRecord?.record && sessionRecord.record.length > 0) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}
