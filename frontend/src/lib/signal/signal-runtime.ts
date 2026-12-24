/**
 * Signal Protocol Service for ZeroChat-TS (signal-wasm v0.2.x)
 *
 * Adapter that exposes the same façade API used by the rest of the app
 * (SignalContext.tsx, services/chat, hooks, ...) but internally drives
 * the new modular signal-wasm 0.2.x API:
 *   - 6 in-memory store instances (Identity/Session/PreKey/SignedPreKey/KyberPreKey/SenderKey)
 *   - WasmProtocolAddress for (uuid, deviceId) addressing
 *   - Module-level functions: generatePreKeys, processPreKeyBundle,
 *     encryptMessage, decryptMessage, encryptGroupMessage, ...
 *
 * All persistence to IndexedDB is preserved (sessions/prekeys/senderKeys
 * are still stored as opaque byte records). On boot the records are
 * imported into the in-memory stores so the WASM side has the same
 * private-key material as before.
 */

// ==================== Type Imports ====================
import type * as SignalWasm from '@getmaapp/signal-wasm';

// ==================== Module Imports ====================
import * as storage from './storage';
// Transparent AES-GCM wrapping for Signal private keys at rest. Only the
// cache-clear hook is needed here (called from `fullLogout()`); all
// wrap/unwrap happens inside the storage layer.
import type {
} from './types';

// Re-export types
export * from './types';

// ==================== WASM Module Loading ====================

/** Тип модуля signal-wasm (namespace-импорт нельзя использовать как тип). */
type SignalWasmModule = typeof SignalWasm;

// Loaded lazily once and cached.
export let wasmModule: SignalWasmModule | null = null;
let wasmReady: Promise<void> | null = null;

// Module-level helpers bound after load.
export let generate_uuid: () => Uint8Array;
export let message_type_sender_key: () => number;

// ==================== State Management ====================

// In-memory store singletons (one set per local identity).
export let identityStore: SignalWasm.WasmInMemIdentityKeyStore | null = null;
export let sessionStore: SignalWasm.WasmInMemSessionStore | null = null;
export let preKeyStore: SignalWasm.WasmInMemPreKeyStore | null = null;
export let signedPreKeyStore: SignalWasm.WasmInMemSignedPreKeyStore | null = null;
export let kyberPreKeyStore: SignalWasm.WasmInMemKyberPreKeyStore | null = null;
export let senderKeyStore: SignalWasm.WasmInMemSenderKeyStore | null = null;

// The current local identity key pair + protocol address.
export let identityKeyPair: SignalWasm.WasmIdentityKeyPair | null = null;
export let localAddress: SignalWasm.WasmProtocolAddress | null = null;

let isInitialized = false;
export function getSignalInitialized(): boolean { return isInitialized; }
export function setSignalInitialized(value: boolean): void { isInitialized = value; }
export let currentUserId = '';
export let currentDeviceId = 0;
export let localUuid = '';

// Counter offsets persisted across sessions. v0.2.0 no longer tracks
// these inside the WASM client, so we own them in JS land.
export const keyCounters = {
  nextPreKeyId: 1,
  nextSignedPreKeyId: 1,
  nextKyberPreKeyId: 1,
};

// Track if PreKeys are loaded in WASM (resets on HMR).
export let wasmPreKeysLoaded = false;

// Track decryption failures for session corruption detection.
export const decryptionFailures = new Map<string, number>();

// ==================== Init-state guards ====================

/**
 * Гарантируют, что соответствующий стор/адрес инициализированы, и возвращают
 * суженное значение. Используются как тенящие локальные константы в головах
 * методов: модульные `let` TS не сужает внутри замыканий (enqueue), а
 * локальные const — сужает. Ошибка та же, что исторически бросал фасад.
 */
export function requireSenderKeyStore(): SignalWasm.WasmInMemSenderKeyStore {
  if (!senderKeyStore) throw new Error('Signal client not initialized');
  return senderKeyStore;
}

export function requireLocalAddress(): SignalWasm.WasmProtocolAddress {
  if (!localAddress) throw new Error('Signal client not initialized');
  return localAddress;
}

export function requireIdentityKeyPair(): SignalWasm.WasmIdentityKeyPair {
  if (!identityKeyPair) throw new Error('Signal client not initialized');
  return identityKeyPair;
}

export function requireIdentityStore(): SignalWasm.WasmInMemIdentityKeyStore {
  if (!identityStore) throw new Error('Signal client not initialized');
  return identityStore;
}

export function requireSessionStore(): SignalWasm.WasmInMemSessionStore {
  if (!sessionStore) throw new Error('Signal client not initialized');
  return sessionStore;
}

export function requirePreKeyStore(): SignalWasm.WasmInMemPreKeyStore {
  if (!preKeyStore) throw new Error('Signal client not initialized');
  return preKeyStore;
}

export function requireSignedPreKeyStore(): SignalWasm.WasmInMemSignedPreKeyStore {
  if (!signedPreKeyStore) throw new Error('Signal client not initialized');
  return signedPreKeyStore;
}

export function requireKyberPreKeyStore(): SignalWasm.WasmInMemKyberPreKeyStore {
  if (!kyberPreKeyStore) throw new Error('Signal client not initialized');
  return kyberPreKeyStore;
}

/** Ошибка с метками восстановления сессии (читают верхние слои расшифровки). */
interface SessionRecoveryError extends Error {
  code?: string;
  requiresNewSession?: boolean;
}

export function markSessionRecovery(error: Error, code: string): void {
  const tagged = error as SessionRecoveryError;
  tagged.code = code;
  tagged.requiresNewSession = true;
}

/** Легаси-форма «клиента» для совместимости: набор сторов состояния. */
export interface SignalClientStoresBag {
  identityStore: SignalWasm.WasmInMemIdentityKeyStore | null;
  sessionStore: SignalWasm.WasmInMemSessionStore | null;
  preKeyStore: SignalWasm.WasmInMemPreKeyStore | null;
  signedPreKeyStore: SignalWasm.WasmInMemSignedPreKeyStore | null;
  kyberPreKeyStore: SignalWasm.WasmInMemKyberPreKeyStore | null;
  senderKeyStore: SignalWasm.WasmInMemSenderKeyStore | null;
  identityKeyPair: SignalWasm.WasmIdentityKeyPair | null;
  localAddress: SignalWasm.WasmProtocolAddress | null;
}

// ==================== Operation Queue (Mutex) ====================
// Serialize WASM operations to prevent ratchet state corruption.

type QueuedOperation<T> = () => Promise<T>;

class SignalOperationQueue {
  private queue: Promise<void> = Promise.resolve();
  private pendingOperations = 0;

  async enqueue<T>(operation: QueuedOperation<T>): Promise<T> {
    this.pendingOperations++;
    const opId = `${Date.now()}-${this.pendingOperations}`;

    const tail = this.queue;

    let resolve!: (value: T) => void;
    let reject!: (reason: unknown) => void;
    const resultPromise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });

    this.queue = tail.catch(() => undefined).then(async () => {
      try {
        const result = await operation();
        resolve(result);
      } catch (error) {
        console.error(`[SignalQueue] Operation ${opId} failed:`, error);
        reject(error);
      } finally {
        this.pendingOperations--;
      }
    });

    return resultPromise;
  }
}

export const operationQueue = new SignalOperationQueue();

// ==================== WASM Module Loader ====================

export async function loadSignalModule(): Promise<SignalWasmModule> {
  if (wasmModule && wasmReady) {
    await wasmReady;
    return wasmModule;
  }

  if (!wasmReady) {
    const module = await import('@getmaapp/signal-wasm');

    // Prefer initSync with a bundled .wasm asset (works in jsdom/test
    // environments that don't implement fetch for file:// URLs). Fall
    // back to the async default() init in the browser.
    try {
      // Vite/webpack will inline this as a URL string at build time;
      // in Node tests we resolve the file from node_modules directly.
      let wasmBytes: Uint8Array | undefined;
      try {
        // Browser: Vite resolves `?url` imports to the asset URL.
        // We don't use that here; instead we try the in-memory path.
        const { readFileSync } = await import('node:fs');
        const { resolve } = await import('node:path');
        const wasmPath = resolve(
          (await import('node:url')).fileURLToPath(new URL('.', import.meta.url)),
          '../../../node_modules/@getmaapp/signal-wasm/signal_wasm_bg.wasm',
        );
        wasmBytes = new Uint8Array(readFileSync(wasmPath));
      } catch {
        // Not in Node — fall through to async init.
      }

      if (wasmBytes && typeof module.initSync === 'function') {
        module.initSync({ module: wasmBytes });
        wasmReady = Promise.resolve();
      } else if (module.default && typeof module.default === 'function') {
        wasmReady = module.default().then(() => undefined);
        await wasmReady;
      } else {
        throw new Error('WASM initialization function not found');
      }
    } catch (err) {
      // Last resort: try async init.
      if (module.default && typeof module.default === 'function') {
        wasmReady = module.default().then(() => undefined);
        await wasmReady;
      } else {
        throw err;
      }
    }

    wasmModule = module;
    generate_uuid = module.generate_uuid;
    message_type_sender_key = module.message_type_sender_key;
    return module;
  }

  await wasmReady;
  return wasmModule!;
}

// ==================== Address / Key Helpers ====================

export function makeAddress(uuid: string, deviceId: number): SignalWasm.WasmProtocolAddress {
  return new wasmModule!.WasmProtocolAddress(uuid, deviceId);
}

// ==================== signal-wasm 0.6 Compatibility Helpers ====================

/**
 * signal-wasm 0.6.0 (BREAKING): `decryptMessage` returns a
 * `WasmDecryptResult` object (`{ plaintext, kyberPreKeyId?, ... }`) instead
 * of a raw `Uint8Array`. Extract the plaintext bytes in a version-agnostic
 * way so the façade keeps working with both shapes.
 */
export function plaintextOf(result: unknown): Uint8Array {
  if (result instanceof Uint8Array) return result;
  const maybe = result as { plaintext?: Uint8Array } | null;
  if (maybe && maybe.plaintext instanceof Uint8Array) return maybe.plaintext;
  throw new Error('decryptMessage returned an unexpected result shape');
}

/**
 * signal-wasm 0.4.0 (BREAKING): every `distributionId` parameter must be a
 * caller-minted UUID string. ZeroChat chat ids are cuids, so we derive a
 * deterministic UUIDv5 from the chat id. Derivation is pure — every member
 * of a group computes the same distribution id for the same chat.
 */
const UUID_V5_NAMESPACE = '9d1f3a52-7c4e-4b6a-8f2d-3e5a9c1b7d80'; // ZeroChat group namespace
const distributionIdCache = new Map<string, string>();

function isUuidString(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

async function uuidV5(name: string, namespace: string): Promise<string> {
  const hexToBytes = (hex: string): Uint8Array => {
    const clean = hex.replace(/-/g, '');
    const out = new Uint8Array(16);
    for (let i = 0; i < 16; i++) {
      out[i] = parseInt(clean.substring(i * 2, i * 2 + 2), 16);
    }
    return out;
  };
  const nsBytes = hexToBytes(namespace);
  const nameBytes = new TextEncoder().encode(name);
  const input = new Uint8Array(nsBytes.length + nameBytes.length);
  input.set(nsBytes, 0);
  input.set(nameBytes, nsBytes.length);
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-1', input)).subarray(0, 16);
  // RFC 4122 version 5 + variant bits.
  hash[6] = (hash[6]! & 0x0f) | 0x50;
  hash[8] = (hash[8]! & 0x3f) | 0x80;
  const hex = Array.from(hash)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Map a chat id (cuid / UUID / any string) to the UUID distribution id
 * required by signal-wasm >= 0.4.0. UUID inputs pass through unchanged so
 * previously-created UUID distributions keep working.
 */
export async function distId(chatOrGroupId: string): Promise<string> {
  if (isUuidString(chatOrGroupId)) return chatOrGroupId;
  let cached = distributionIdCache.get(chatOrGroupId);
  if (!cached) {
    cached = await uuidV5(chatOrGroupId, UUID_V5_NAMESPACE);
    distributionIdCache.set(chatOrGroupId, cached);
  }
  return cached;
}

/**
 * Reconstruct a WasmIdentityKeyPair from raw key bytes persisted in
 * IndexedDB. Supports both legacy 32-byte raw Ed25519 keys and the
 * v0.2.x serialized protobuf form (which is longer).
 */
export function identityFromStoredBytes(publicKey: Uint8Array, privateKey: Uint8Array): SignalWasm.WasmIdentityKeyPair {
  const W = wasmModule!;
  const pub = W.WasmPublicKey.deserialize(publicKey);
  const priv = W.WasmPrivateKey.deserialize(privateKey);
  return new W.WasmIdentityKeyPair(pub, priv);
}

// ==================== Session Save Helper ====================

/**
 * Save a session to IndexedDB after encryption/decryption so the
 * ratchet state survives page reloads.
 */
export async function saveSession(
  remoteUuid: string,
  remoteDeviceId: number,
): Promise<void> {
  if (!sessionStore || !localUuid) {
    return;
  }
  try {
    const address = makeAddress(remoteUuid, remoteDeviceId);
    const sessionBytes = await sessionStore.export_session(address);
    if (sessionBytes && sessionBytes.length > 0) {
      await storage.storeSessionWithRecord(localUuid, remoteUuid, remoteDeviceId, sessionBytes);
    }
  } catch (e) {
    // Best-effort: do not crash the encrypt/decrypt path on persistence errors.
    console.warn('[Signal] saveSession failed:', e);
  }
}

// ==================== Internal Helpers ====================

/**
 * Free all in-memory store instances. Safe to call when nothing is allocated.
 */
export function freeAllStores(): void {
  for (const store of [identityStore, sessionStore, preKeyStore, signedPreKeyStore, kyberPreKeyStore, senderKeyStore, identityKeyPair, localAddress]) {
    if (store && typeof store.free === 'function') {
      try {
        store.free();
      } catch {
        // ignore
      }
    }
  }
  identityStore = null;
  sessionStore = null;
  preKeyStore = null;
  signedPreKeyStore = null;
  kyberPreKeyStore = null;
  senderKeyStore = null;
  identityKeyPair = null;
  localAddress = null;
}

/**
 * Ensure a session from IndexedDB is loaded into the WASM session store
 * before encrypt/decrypt. Idempotent.
 */

// ==================== State Setters ====================
// ESM imported bindings are read-only; split modules mutate the shared
// runtime state through these setters (RULES.md §1.11 decomposition).

export function setWasmModule(value: SignalWasmModule | null): void { wasmModule = value; }
export function setCurrentUserId(value: string): void { currentUserId = value; }
export function setCurrentDeviceId(value: number): void { currentDeviceId = value; }
export function setLocalUuid(value: string): void { localUuid = value; }
export function setIdentityStore(value: SignalWasm.WasmInMemIdentityKeyStore | null): void { identityStore = value; }
export function setSessionStore(value: SignalWasm.WasmInMemSessionStore | null): void { sessionStore = value; }
export function setPreKeyStore(value: SignalWasm.WasmInMemPreKeyStore | null): void { preKeyStore = value; }
export function setSignedPreKeyStore(value: SignalWasm.WasmInMemSignedPreKeyStore | null): void { signedPreKeyStore = value; }
export function setKyberPreKeyStore(value: SignalWasm.WasmInMemKyberPreKeyStore | null): void { kyberPreKeyStore = value; }
export function setSenderKeyStore(value: SignalWasm.WasmInMemSenderKeyStore | null): void { senderKeyStore = value; }
export function setIdentityKeyPair(value: SignalWasm.WasmIdentityKeyPair | null): void { identityKeyPair = value; }
export function setLocalAddress(value: SignalWasm.WasmProtocolAddress | null): void { localAddress = value; }
export function setWasmPreKeysLoaded(value: boolean): void { wasmPreKeysLoaded = value; }
