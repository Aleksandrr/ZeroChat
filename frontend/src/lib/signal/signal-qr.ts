/**
 * QR safety-number helpers (feature 2026-12-23).
 *
 * Split out of signal-standalone.ts into its own module so the code ships
 * in the SafetyNumberDialog's LAZY chunk instead of the initial signal
 * chunk (bundle-budget compensation — the 204 KB cap must not grow).
 *
 * The functions need only the live runtime bindings (identity key pair,
 * local uuid, wasm module) — no store access — so importing directly
 * from ./signal-runtime keeps them tree-shakeable out of the initial
 * bundle while using the exact same initialized state.
 */

import type * as SignalWasm from '@getmaapp/signal-wasm';

import { identityKeyPair, localUuid, wasmModule } from './signal-runtime';

/** libsignal fingerprint pair: displayable digits + binary QR payload. */
export interface SafetyNumberFull {
  /** 60 decimal digits (12 groups of 5). */
  displayable: string;
  /** Binary scannable fingerprint — the payload the OTHER side's QR
   * scanner must decode and feed into verifyScannedSafetyNumber. */
  scannable: Uint8Array;
}

/**
 * Full safety number for QR verification: the displayable digits plus the
 * binary scannable fingerprint of MY side of the pair. Render the
 * scannable bytes as a QR code; the contact scans it with their camera and
 * their client verifies via verifyScannableFingerprint against THEIR view
 * of the pair.
 */
export async function generateSafetyNumberFull(
  contactUuid: string,
  contactIdentityKey: Uint8Array,
): Promise<SafetyNumberFull> {
  if (!identityKeyPair) {
    throw new Error('SignalClient not initialized');
  }
  const W = wasmModule as typeof SignalWasm;
  const contactPub = W.WasmPublicKey.deserialize(contactIdentityKey);
  const sn = W.generateSafetyNumber(localUuid, identityKeyPair.public_key, contactUuid, contactPub);
  if (!sn) throw new Error('generateSafetyNumber returned nothing');
  const result: SafetyNumberFull = {
    displayable: sn.displayable,
    scannable: sn.scannable,
  };
  sn.free();
  return result;
}

/**
 * Verify a QR-scanned fingerprint (the OTHER side's scannable bytes)
 * against MY view of the identity pair. Returns true iff both identity
 * keys match — i.e. the scanned device really is the contact we think it
 * is, and our own key is the one they see. On success the caller marks
 * the contact verified (TOFU state).
 *
 * NOTE: the wasm raises SignalError for malformed payloads instead of
 * returning false (pinned by the backend safety-number-qr tests) —
 * callers must treat a throw as a mismatch.
 */
export async function verifyScannedSafetyNumber(
  scanned: Uint8Array,
  contactUuid: string,
  contactIdentityKey: Uint8Array,
): Promise<boolean> {
  if (!identityKeyPair) {
    throw new Error('SignalClient not initialized');
  }
  const W = wasmModule as typeof SignalWasm;
  const contactPub = W.WasmPublicKey.deserialize(contactIdentityKey);
  return W.verifyScannableFingerprint(
    scanned,
    localUuid,
    identityKeyPair.public_key,
    contactUuid,
    contactPub,
  );
}
