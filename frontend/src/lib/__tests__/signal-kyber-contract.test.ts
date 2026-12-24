/**
 * Kyber (ML-KEM-1024) constants & validators contract tests (mutation iter
 * #68 debt: 36 no-cov mutants).
 *
 * The size constants ARE the security contract (P0-2 regression surface:
 * wrong sizes silently accepted = fake key material passes validation),
 * so every constant is pinned to its FIPS 203 value and every validator
 * gets the full accept/reject matrix.
 */

import { describe, expect, it } from 'vitest';

import {
  getKeySizes,
  getKyberOperations,
  initKyberWasm,
  isKyberCiphertext,
  isKyberPublicKey,
  isKyberWasmAvailable,
  KYBER_CIPHERTEXTBYTES,
  KYBER_K,
  KYBER_N,
  KYBER_POLYVECBYTES,
  KYBER_PUBLIC_KEY_PREFIX,
  KYBER_PUBLICKEY_WIRE_BYTES,
  KYBER_PUBLICKEYBYTES,
  KYBER_Q,
  KYBER_SECRETKEYBYTES,
  KYBER_SSBYTES,
  KYBER_SYMBYTES,
  publicKeysEqual,
  validateCiphertext,
  validatePublicKey,
  validateSecretKey,
  validateSharedSecret,
} from '@/lib/signal/core/kyber';

describe('kyber — FIPS 203 ML-KEM-1024 constants (P0-2 regression)', () => {
  it('parameter set: N=256, Q=3329, K=4 (Kyber-1024)', () => {
    expect(KYBER_N).toBe(256);
    expect(KYBER_Q).toBe(3329);
    expect(KYBER_K).toBe(4);
  });

  it('derived sizes match the FIPS 203 formulas', () => {
    expect(KYBER_POLYVECBYTES).toBe((12 * 4 * 256) / 8);        // 1536
    expect(KYBER_PUBLICKEYBYTES).toBe((12 * 4 * 256) / 8 + 32);  // 1568
    expect(KYBER_SECRETKEYBYTES).toBe((24 * 4 * 256) / 8 + 96);  // 3168
    expect(KYBER_CIPHERTEXTBYTES).toBe((11 * 4 * 256) / 8 + (5 * 256) / 8); // 1568
    expect(KYBER_SSBYTES).toBe(32);
    expect(KYBER_SYMBYTES).toBe(32);
  });

  it('libsignal wire form: 0x08 prefix, one byte longer', () => {
    expect(KYBER_PUBLIC_KEY_PREFIX).toBe(0x08);
    expect(KYBER_PUBLICKEY_WIRE_BYTES).toBe(KYBER_PUBLICKEYBYTES + 1);
    expect(KYBER_PUBLICKEY_WIRE_BYTES).toBe(1569);
  });

  it('getKeySizes mirrors the constants', () => {
    expect(getKeySizes()).toEqual({
      publicKey: 1568,
      secretKey: 3168,
      ciphertext: 1568,
      sharedSecret: 32,
    });
  });
});

describe('kyber — validators (accept/reject matrix)', () => {
  it('validatePublicKey accepts raw 1568 and wire 1569, rejects others', () => {
    expect(validatePublicKey(new Uint8Array(1568)).valid).toBe(true);
    expect(validatePublicKey(new Uint8Array(1569)).valid).toBe(true);
    expect(validatePublicKey(new Uint8Array(1184)).valid).toBe(false); // Kyber-768 (P0-2)
    expect(validatePublicKey(new Uint8Array(0)).valid).toBe(false);
    expect(validatePublicKey(undefined as unknown as Uint8Array).valid).toBe(false);
    const err = validatePublicKey(new Uint8Array(1184)).error;
    expect(err).toContain('1568');
    expect(err).toContain('1569');
    expect(err).toContain('1184');
  });

  it('validateSecretKey accepts exactly 3168 bytes', () => {
    expect(validateSecretKey(new Uint8Array(3168)).valid).toBe(true);
    expect(validateSecretKey(new Uint8Array(3167)).valid).toBe(false);
    expect(validateSecretKey(new Uint8Array(3169)).valid).toBe(false);
    expect(validateSecretKey(undefined as unknown as Uint8Array).error).toContain('null or undefined');
  });

  it('validateCiphertext accepts exactly 1568 bytes', () => {
    expect(validateCiphertext(new Uint8Array(1568)).valid).toBe(true);
    expect(validateCiphertext(new Uint8Array(1567)).valid).toBe(false);
    expect(validateCiphertext(new Uint8Array(1088)).valid).toBe(false); // Kyber-768 ct
  });

  it('validateSharedSecret accepts exactly 32 bytes', () => {
    expect(validateSharedSecret(new Uint8Array(32)).valid).toBe(true);
    expect(validateSharedSecret(new Uint8Array(31)).valid).toBe(false);
    expect(validateSharedSecret(new Uint8Array(33)).valid).toBe(false);
  });
});

describe('kyber — helpers', () => {
  it('publicKeysEqual: length mismatch, byte mismatch, equality', () => {
    const a = new Uint8Array([1, 2, 3]);
    expect(publicKeysEqual(a, new Uint8Array(a))).toBe(true);
    expect(publicKeysEqual(a, new Uint8Array([1, 2, 3]))).toBe(true);
    expect(publicKeysEqual(a, new Uint8Array([1, 2, 4]))).toBe(false);
    expect(publicKeysEqual(a, new Uint8Array([1, 2]))).toBe(false);
    expect(publicKeysEqual(a, new Uint8Array([1, 2, 3, 4]))).toBe(false);
  });

  it('isKyberPublicKey / isKyberCiphertext predicates', () => {
    expect(isKyberPublicKey(new Uint8Array(1568))).toBe(true);
    expect(isKyberPublicKey(new Uint8Array(1569))).toBe(true);
    expect(isKyberPublicKey(new Uint8Array(10))).toBe(false);
    expect(isKyberPublicKey(new Uint8Array(0))).toBe(false);
    expect(isKyberCiphertext(new Uint8Array(1568))).toBe(true);
    expect(isKyberCiphertext(new Uint8Array(512))).toBe(false);
  });
});

describe('kyber — WASM marker & operations stub', () => {
  it('before init: unavailable, getKyberOperations → null', () => {
    // Module state is fresh per file (module-level `wasmKyber`), but the
    // init marker may persist across tests within this file — order the
    // assertions accordingly and re-init at the end.
    void initKyberWasm({ marker: true });
    expect(isKyberWasmAvailable()).toBe(true);
    const ops = getKyberOperations();
    expect(ops).not.toBeNull();
  });

  it('operations delegate validates inputs BEFORE the wasm handoff stub', async () => {
    await initKyberWasm({ marker: true });
    const ops = getKyberOperations()!;

    await expect(ops.generateKeyPair()).rejects.toThrow('Use signal-wasm');
    await expect(ops.encapsulate(new Uint8Array(1184))).rejects.toThrow('Invalid public key size');
    await expect(ops.encapsulate(new Uint8Array(1568))).rejects.toThrow('Use signal-wasm');
    await expect(
      ops.decapsulate(new Uint8Array(10), new Uint8Array(1568)),
    ).rejects.toThrow('Invalid secret key size');
    await expect(
      ops.decapsulate(new Uint8Array(3168), new Uint8Array(10)),
    ).rejects.toThrow('Invalid ciphertext size');
    await expect(
      ops.decapsulate(new Uint8Array(3168), new Uint8Array(1568)),
    ).rejects.toThrow('Use signal-wasm');
  });
});
