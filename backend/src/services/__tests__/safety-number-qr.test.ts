/**
 * Round-trip validation of the QR safety-number verification flow
 * (feature 2026-12-23) using the exact libsignal WASM build the frontend
 * signs/verifies with.
 *
 * Flow under test (mirrors SafetyNumberDialog):
 *   1. A computes generateSafetyNumber(B) → { displayable, scannable }
 *   2. A renders `scannable` as a QR code (encoder covered by the
 *      frontend qr-render tests)
 *   3. B scans the QR → raw bytes
 *   4. B calls verifyScannableFingerprint(scanned, B_uuid, B_key, A_uuid, A_key)
 *   5. true → both identity keys match → mark verified
 */

import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import {
  initSync,
  WasmPrivateKey,
  generateSafetyNumber,
  verifyScannableFingerprint,
} from '@getmaapp/signal-wasm';

beforeAll(() => {
  const require = createRequire(import.meta.url);
  const jsPath = require.resolve('@getmaapp/signal-wasm/signal_wasm.js');
  const wasmPath = join(dirname(jsPath), 'signal_wasm_bg.wasm');
  initSync({ module: new WebAssembly.Module(readFileSync(wasmPath)) });
});

const uuidA = '11111111-1111-1111-1111-111111111111';
const uuidB = '22222222-2222-2222-2222-222222222222';

describe('QR safety numbers (scannable fingerprint round-trip)', () => {
  it('both sides derive the same displayable digits', () => {
    const privA = WasmPrivateKey.generate();
    const privB = WasmPrivateKey.generate();
    const snA = generateSafetyNumber(uuidA, privA.getPublicKey(), uuidB, privB.getPublicKey());
    const snB = generateSafetyNumber(uuidB, privB.getPublicKey(), uuidA, privA.getPublicKey());
    expect(snA.displayable).toBe(snB.displayable);
    expect(snA.displayable).toMatch(/^\d{60}$/);
  });

  it('B verifies A\'s scanned QR payload → true; mismatched keys → false', () => {
    const privA = WasmPrivateKey.generate();
    const privB = WasmPrivateKey.generate();
    const snA = generateSafetyNumber(uuidA, privA.getPublicKey(), uuidB, privB.getPublicKey());

    // B scans A's QR (the scannable bytes travel through the QR encoder
    // byte-mode unchanged — pinned by the frontend qr-render tests).
    const scanned = snA.scannable;
    expect(scanned.length).toBeGreaterThan(0);

    const ok = verifyScannableFingerprint(
      scanned,
      uuidB,
      privB.getPublicKey(), // B's own view
      uuidA,
      privA.getPublicKey(), // A's key as B knows it
    );
    expect(ok).toBe(true);

    // A MITM/different key on either side fails verification.
    const wrongKey = WasmPrivateKey.generate();
    const bad = verifyScannableFingerprint(
      scanned,
      uuidB,
      privB.getPublicKey(),
      uuidA,
      wrongKey.getPublicKey(), // not the key A signed with
    );
    expect(bad).toBe(false);
  });

  it('garbage bytes are rejected (the wasm throws — frontend maps this to a mismatch)', () => {
    const privB = WasmPrivateKey.generate();
    const junk = new Uint8Array(74).fill(0x41);
    // Empirical behavior: malformed fingerprints raise SignalError instead
    // of returning false. SafetyNumberDialog wraps the call in try/catch
    // and shows the mismatch error — pinned here so the contract is known.
    expect(() =>
      verifyScannableFingerprint(junk, uuidB, privB.getPublicKey(), uuidA, privB.getPublicKey()),
    ).toThrow();
  });
});
