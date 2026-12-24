/**
 * Shared harness for the signal-wasm integration suites: WASM boot (sync
 * init from node_modules bytes with async fallback) and the in-memory
 * user store factory. Decomposed from signal-wasm.test.ts (RULES.md §1.11).
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import init, {
  generateKyberPreKey,
  generatePreKeys,
  generateRegistrationId,
  generateSignedPreKey,
  initSync,
  WasmIdentityKeyPair,
  WasmInMemIdentityKeyStore,
  WasmInMemKyberPreKeyStore,
  WasmInMemPreKeyStore,
  WasmInMemSenderKeyStore,
  WasmInMemSessionStore,
  WasmInMemSignedPreKeyStore,
  WasmPrivateKey,
  WasmProtocolAddress,
} from '@getmaapp/signal-wasm';

export {
  createSenderKeyDistribution,
  decryptGroupMessage,
  decryptMessage,
  encryptGroupMessage,
  encryptMessage,
  generate_random_bytes,
  generate_uuid,
  generateKyberPreKey,
  generatePreKeys,
  generateRegistrationId,
  generateSafetyNumber,
  generateSignedPreKey,
  initSync,
  message_type_pre_key,
  message_type_sender_key,
  message_type_signal,
  processPreKeyBundle,
  processSenderKeyDistribution,
  uuid_from_string,
  uuid_to_string,
  verifySafetyNumber,
  WasmIdentityKeyPair,
  WasmInMemIdentityKeyStore,
  WasmInMemKyberPreKeyStore,
  WasmInMemPreKeyStore,
  WasmInMemSenderKeyStore,
  WasmInMemSessionStore,
  WasmInMemSignedPreKeyStore,
  WasmPrivateKey,
  WasmProtocolAddress,
  WasmPublicKey,
} from '@getmaapp/signal-wasm';

let wasmInitialised = false;

export async function ensureWasm() {
  if (wasmInitialised) return;
  // Use initSync with the .wasm file bytes — avoids jsdom's lack of fetch.
  try {
    const wasmPath = resolve(__dirname, '../../../node_modules/@getmaapp/signal-wasm/signal_wasm_bg.wasm');
    const bytes = readFileSync(wasmPath);
    initSync(bytes);
  } catch {
    // Fall back to async init (will work in a real browser-like env).
    await init();
  }
  wasmInitialised = true;
}

/** Build a complete in-memory store bag for one user. */
export async function makeUser(name: string, deviceId: number) {
  await ensureWasm();

  const privateKey = WasmPrivateKey.generate();
  const publicKey = privateKey.getPublicKey();
  const identityKeyPair = new WasmIdentityKeyPair(publicKey, privateKey);
  const registrationId = generateRegistrationId();
  const address = new WasmProtocolAddress(name, deviceId);

  const identityStore = new WasmInMemIdentityKeyStore(identityKeyPair, registrationId);
  const sessionStore = new WasmInMemSessionStore();
  const preKeyStore = new WasmInMemPreKeyStore();
  const signedPreKeyStore = new WasmInMemSignedPreKeyStore();
  const kyberPreKeyStore = new WasmInMemKyberPreKeyStore();
  const senderKeyStore = new WasmInMemSenderKeyStore();

  // Generate one batch of prekeys + signed prekey + kyber prekey.
  const preKeys = await generatePreKeys(1, 5, preKeyStore);
  const signedPreKey = await generateSignedPreKey(1, identityKeyPair, signedPreKeyStore);
  const kyberPreKey = await generateKyberPreKey(1, identityKeyPair, kyberPreKeyStore);

  return {
    name,
    deviceId,
    privateKey,
    publicKey,
    identityKeyPair,
    registrationId,
    address,
    identityStore,
    sessionStore,
    preKeyStore,
    signedPreKeyStore,
    kyberPreKeyStore,
    senderKeyStore,
    preKeys,
    signedPreKey,
    kyberPreKey,
  };
}
