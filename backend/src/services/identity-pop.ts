/**
 * Identity Proof-of-Possession (PoP) — server-side verification.
 *
 * Threat model (owner directive 2026-12-23, «Identity PoP» feature):
 * before this module, /keys/pqxdh/publish accepted ANY shape-valid
 * identityKeyPub + signedPreKey pair — the signature strings were never
 * verified server-side. A malicious authenticated user could register an
 * identity key they do NOT control (e.g. copied from a leaked bundle):
 * peers encrypting to that key get a silent black hole (nobody can
 * decrypt), and TOFU state gets poisoned for everyone who fetched the
 * fake bundle.
 *
 * Fix: the publishing client must now prove possession of the identity
 * PRIVATE key. The signal-wasm crate (the exact same Rust/libsignal build
 * the browser client uses — @getmaapp/signal-wasm 0.109.1) runs in Node
 * via initSync, giving us signature verification that is bit-compatible
 * with the client's XEd25519 signing (signWithIdentityKey).
 *
 * Verification surface:
 *   1. popSignature — XEdDSA signature over a canonical, deterministic
 *      challenge binding (userId, deviceId, identityKeyPub, signedPreKey
 *      pub). Deterministic => stateless: no nonce table, no replay window
 *      to manage. Replaying the same publish with the same signature is
 *      idempotent (the server comment in the publish route already
 *      documents idempotency); reusing the signature for a DIFFERENT key
 *      fails because the key material is inside the signed bytes.
 *   2. signedPreKey.sig — libsignal signs the SPK public key bytes with
 *      the identity key; we verify it over exactly those bytes (verified
 *      empirically against generateSignedPreKey output).
 *   3. pqLastResortPreKey.sig / pqOneTimePreKeys[].sig — same pattern
 *      for Kyber prekeys (sig over the kyber public key bytes, verified
 *      empirically against generateKyberPreKey output).
 *
 * Failure semantics: all verification failures are 403 (the request was
 * authenticated but the proof is invalid), with distinct error codes so
 * legitimate clients can distinguish "your client is too old" from
 * "your key material doesn't match".
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import {
  initSync,
  verifyIdentitySignature,
  WasmPublicKey,
} from '@getmaapp/signal-wasm';
import { decodeBase64 } from './crypto-utils.js';

// ==================== WASM bootstrap (lazy singleton) ====================

let wasmReady = false;
let wasmInitError: string | null = null;

/** Idempotently initialize the libsignal WASM module in Node. */
function ensureWasm(): void {
  if (wasmReady) return;
  if (wasmInitError) throw new Error(`signal-wasm init failed earlier: ${wasmInitError}`);
  try {
    // Resolve the package location the same way Node does, then feed the
    // raw .wasm to initSync. We must pass a WebAssembly.Module (not a
    // Buffer) — the wasm-bindgen glue destructure-checks the object form.
    const require = createRequire(import.meta.url);
    const jsPath = require.resolve('@getmaapp/signal-wasm/signal_wasm.js');
    const wasmPath = join(dirname(jsPath), 'signal_wasm_bg.wasm');
    const mod = new WebAssembly.Module(readFileSync(wasmPath));
    initSync({ module: mod });
    wasmReady = true;
  } catch (err) {
    wasmInitError = err instanceof Error ? err.message : String(err);
    throw new Error(`signal-wasm init failed: ${wasmInitError}`, { cause: err });
  }
}

/** Test/bootstrap hook: force WASM initialization (idempotent). */
export function ensureWasmInitialized(): void {
  ensureWasm();
}

// ==================== Canonical challenge ====================

/** Domain-separated PoP challenge version tag. */
export const POP_CHALLENGE_VERSION = 'zc-pop-v1';

/**
 * Deterministic PoP challenge bytes. The client signs exactly these bytes
 * with signWithIdentityKey(identityPrivateKey, challenge).
 *
 * Canonical form (UTF-8 of the pipe-joined string):
 *   zc-pop-v1|<userId>|<deviceId-or-empty>|<identityKeyPubBase64>|<signedPreKeyPubBase64>
 *
 * Every field is the literal string that appears in the publish payload,
 * so client and server derive identical bytes without any negotiation.
 */
export function buildPopChallenge(
  userId: string,
  deviceId: string | number | null | undefined,
  identityKeyPubBase64: string,
  signedPreKeyPubBase64: string,
): Uint8Array {
  const canonical = [
    POP_CHALLENGE_VERSION,
    userId,
    deviceId === null || deviceId === undefined ? '' : String(deviceId),
    identityKeyPubBase64,
    signedPreKeyPubBase64,
  ].join('|');
  return new TextEncoder().encode(canonical);
}

// ==================== Verification primitives ====================

/**
 * Verify an XEdDSA signature made by the given X25519 identity public key
 * over arbitrary message bytes. Returns false (never throws) on malformed
 * base64 or a bad key — callers map false to 403.
 */
export function verifyIdentitySignatureBase64(
  identityPubBase64: string,
  message: Uint8Array,
  signatureBase64: string,
): boolean {
  ensureWasm();
  try {
    const pubBytes = decodeBase64(identityPubBase64);
    const sigBytes = decodeBase64(signatureBase64);
    if (pubBytes.length === 0 || sigBytes.length === 0) return false;
    const pub = WasmPublicKey.deserialize(pubBytes);
    try {
      return verifyIdentitySignature(pub, message, sigBytes);
    } finally {
      pub.free();
    }
  } catch {
    // Malformed key/signature — not a valid proof.
    return false;
  }
}

/**
 * Verify a libsignal prekey signature: the signature an identity key
 * makes over a prekey's public key bytes (SPK and Kyber alike).
 */
export function verifyPreKeySignatureBase64(
  identityPubBase64: string,
  preKeyPubBase64: string,
  signatureBase64: string,
): boolean {
  ensureWasm();
  try {
    const preKeyBytes = decodeBase64(preKeyPubBase64);
    if (preKeyBytes.length === 0) return false;
    return verifyIdentitySignatureBase64(identityPubBase64, preKeyBytes, signatureBase64);
  } catch {
    return false;
  }
}

// ==================== High-level PoP gate ====================

export type PopCheckResult =
  | { ok: true }
  | { ok: false; code: string; message: string };

/**
 * Full PoP gate for /keys/pqxdh/publish.
 *
 * @param userId            authenticated user id (JWT)
 * @param deviceId          payload deviceId (Signal numeric id; may be null)
 * @param identityKeyPub    payload identity key (base64, 33-byte X25519 with 0x05 prefix)
 * @param signedPreKey      payload SPK { id, pub, sig }
 * @param popSignature      payload PoP signature (base64 XEdDSA over buildPopChallenge)
 */
export function checkPublishPoP(params: {
  userId: string;
  deviceId: string | number | null | undefined;
  identityKeyPub: string;
  signedPreKey: { id: number; pub: string; sig: string };
  popSignature: string | undefined;
}): PopCheckResult {
  const { userId, deviceId, identityKeyPub, signedPreKey, popSignature } = params;

  if (typeof popSignature !== 'string' || popSignature.length === 0) {
    return {
      ok: false,
      code: 'POP_MISSING',
      message:
        'Proof-of-possession required: sign the canonical challenge with your identity key ' +
        '(zc-pop-v1|userId|deviceId|identityKeyPub|signedPreKeyPub) and send it as popSignature',
    };
  }

  // 1. PoP signature over the canonical challenge.
  const challenge = buildPopChallenge(userId, deviceId, identityKeyPub, signedPreKey.pub);
  if (!verifyIdentitySignatureBase64(identityKeyPub, challenge, popSignature)) {
    return {
      ok: false,
      code: 'POP_INVALID',
      message: 'Proof-of-possession failed: popSignature does not verify against the published identity key',
    };
  }

  // 2. SPK signature integrity (libsignal: sig over the SPK public key bytes).
  if (!verifyPreKeySignatureBase64(identityKeyPub, signedPreKey.pub, signedPreKey.sig)) {
    return {
      ok: false,
      code: 'SPK_SIGNATURE_INVALID',
      message: 'signedPreKey.sig does not verify against the published identity key',
    };
  }

  return { ok: true };
}
