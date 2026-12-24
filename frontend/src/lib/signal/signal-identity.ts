/**
 * Identity + prekey generation (implementation core).
 *
 * The private method bodies of SignalProtocol's initialize() half,
 * extracted as module functions (RULES.md §1.11).
 */
import type * as SignalWasm from '@getmaapp/signal-wasm';

import { ensureKeys } from './signal-keys';
import {
  currentDeviceId,
  currentUserId,
  identityFromStoredBytes,
  keyCounters,
  localUuid,
  requireIdentityKeyPair,
  requireKyberPreKeyStore,
  requirePreKeyStore,
  requireSignedPreKeyStore,
  setIdentityKeyPair,
  setIdentityStore,
  setKyberPreKeyStore,
  setLocalAddress,
  setPreKeyStore,
  setSenderKeyStore,
  setSessionStore,
  setSignedPreKeyStore,
  wasmModule,
} from './signal-runtime';
import * as storage from './storage';
import type {
} from './types';
import * as utils from './utils';

export async function restoreIdentityOp(
  registrationId: number,
  identityKey: { publicKey: Uint8Array; privateKey: Uint8Array },
): Promise<void> {
  const W = wasmModule!;

  const ikp = identityFromStoredBytes(identityKey.publicKey, identityKey.privateKey);
  setIdentityKeyPair(ikp);
  setLocalAddress(new W.WasmProtocolAddress(localUuid, currentDeviceId));

  setIdentityStore(new W.WasmInMemIdentityKeyStore(ikp, registrationId));
  setSessionStore(new W.WasmInMemSessionStore());
  setPreKeyStore(new W.WasmInMemPreKeyStore());
  setSignedPreKeyStore(new W.WasmInMemSignedPreKeyStore());
  setKyberPreKeyStore(new W.WasmInMemKyberPreKeyStore());
  setSenderKeyStore(new W.WasmInMemSenderKeyStore());

  // Restore offsets if previously persisted.
  const storedState = await storage.loadSignalClientState();
  if (storedState) {
    keyCounters.nextPreKeyId = storedState.nextPreKeyId ?? 1;
    keyCounters.nextSignedPreKeyId = storedState.nextSignedPreKeyId ?? 1;
    keyCounters.nextKyberPreKeyId = storedState.nextKyberPreKeyId ?? 1;
  }

  await ensureKeys();
}

export async function generateIdentityOp(registrationId: number): Promise<void> {
  const W = wasmModule!;

  const privateKey = W.WasmPrivateKey.generate();
  const publicKey = privateKey.getPublicKey();
  const ikp = new W.WasmIdentityKeyPair(publicKey, privateKey);
  setIdentityKeyPair(ikp);
  setLocalAddress(new W.WasmProtocolAddress(localUuid, currentDeviceId));

  setIdentityStore(new W.WasmInMemIdentityKeyStore(ikp, registrationId));
  setSessionStore(new W.WasmInMemSessionStore());
  setPreKeyStore(new W.WasmInMemPreKeyStore());
  setSignedPreKeyStore(new W.WasmInMemSignedPreKeyStore());
  setKyberPreKeyStore(new W.WasmInMemKyberPreKeyStore());
  setSenderKeyStore(new W.WasmInMemSenderKeyStore());

  const pubSer = publicKey.serialize();
  const privSer = privateKey.serialize();
  await storage.storeIdentityKey(currentUserId, utils.uint8ArrayToBase64(pubSer), utils.uint8ArrayToBase64(privSer));

  await generateAndStorePreKeysOp(100);
  await generateAndStoreSignedPreKeyOp();
  await generateAndStoreKyberPreKeyOp();
}

export async function generateAndStorePreKeysOp(count: number): Promise<SignalWasm.WasmPreKey[]> {
  const preKeyStore = requirePreKeyStore();
  const startId = keyCounters.nextPreKeyId;
  const preKeys = await wasmModule!.generatePreKeys(startId, count, preKeyStore);
  keyCounters.nextPreKeyId += count;

  for (const pk of preKeys) {
    const pkId = pk.id;
    const pkPublicKey = pk.public_key;
    const pkRecord = pk.record;
    if (pkId && pkPublicKey) {
      await storage.storePreKey({
        id: pkId,
        publicKey: utils.uint8ArrayToBase64(pkPublicKey),
        record: pkRecord ? utils.uint8ArrayToBase64(pkRecord) : '',
        createdAt: Date.now(),
      });
    }
  }
  return preKeys;
}

export async function generateAndStoreSignedPreKeyOp(): Promise<SignalWasm.WasmSignedPreKey> {
  const identityKeyPair = requireIdentityKeyPair();
  const signedPreKeyStore = requireSignedPreKeyStore();
  const spk = await wasmModule!.generateSignedPreKey(keyCounters.nextSignedPreKeyId, identityKeyPair, signedPreKeyStore);
  keyCounters.nextSignedPreKeyId += 1;

  if (spk?.id && spk?.public_key && localUuid && spk.record) {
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
  return spk;
}

export async function generateAndStoreKyberPreKeyOp(): Promise<SignalWasm.WasmKyberPreKey> {
  const identityKeyPair = requireIdentityKeyPair();
  const kyberPreKeyStore = requireKyberPreKeyStore();
  const kpk = await wasmModule!.generateKyberPreKey(keyCounters.nextKyberPreKeyId, identityKeyPair, kyberPreKeyStore);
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
  }
  return kpk;
}
