/**
 * Tests for signal/core/{kyber,double-ratchet,x3dh,pqxdh}.ts.
 *
 * These modules are mostly thin validation/utility wrappers around the
 * WASM layer (post v0.2 migration). The tests verify the pure-JS parts:
 *   - Constants and size calculations
 *   - Validation functions (validate*, is*)
 *   - Helpers (publicKeysEqual, findSkippedMessageKey, etc.)
 *
 * Functions that simply delegate to the WASM client (encryptMessage,
 * decryptMessage, processPreKeyBundle) are tested via mocks — the real
 * WASM paths are already covered by signal-wasm.test.ts.
 */


import { describe, expect, it } from 'vitest';

// ==================== kyber.ts ====================
import {
  isKyberCiphertext,
  isKyberPublicKey,
  KYBER_CIPHERTEXTBYTES,
  KYBER_K,
  KYBER_N,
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

describe('signal/core/kyber — constants', () => {
  it('KYBER_N is the polynomial degree 256', () => {
    expect(KYBER_N).toBe(256);
  });

  it('KYBER_Q is the prime modulus 3329', () => {
    expect(KYBER_Q).toBe(3329);
  });

  it('KYBER_K is the vector dimension 4 (ML-KEM-1024 / Kyber-1024)', () => {
    expect(KYBER_K).toBe(4);
  });

  it('KYBER_SSBYTES is the shared-secret length 32', () => {
    expect(KYBER_SSBYTES).toBe(32);
  });

  it('KYBER_SYMBYTES is the symmetric key length 32', () => {
    expect(KYBER_SYMBYTES).toBe(32);
  });

  it('KYBER_PUBLICKEYBYTES is 12*K*N/8 + 32 = 1568 (FIPS 203 ML-KEM-1024)', () => {
    expect(KYBER_PUBLICKEYBYTES).toBe((12 * KYBER_K * KYBER_N) / 8 + 32);
    expect(KYBER_PUBLICKEYBYTES).toBe(1568);
  });

  it('KYBER_SECRETKEYBYTES is 24*K*N/8 + 3*32 = 3168 (FIPS 203 ML-KEM-1024)', () => {
    expect(KYBER_SECRETKEYBYTES).toBe((24 * KYBER_K * KYBER_N) / 8 + 3 * 32);
    expect(KYBER_SECRETKEYBYTES).toBe(3168);
  });

  it('KYBER_CIPHERTEXTBYTES is du*K*N/8 + dv*N/8 = 1568 (FIPS 203 ML-KEM-1024, du=11 dv=5)', () => {
    expect(KYBER_CIPHERTEXTBYTES).toBe((11 * KYBER_K * KYBER_N) / 8 + (5 * KYBER_N) / 8);
    expect(KYBER_CIPHERTEXTBYTES).toBe(1568);
  });
});

describe('signal/core/kyber — validatePublicKey', () => {
  it('rejects null/undefined', () => {
    expect(validatePublicKey(null as unknown as Uint8Array).valid).toBe(false);
    expect(validatePublicKey(undefined as unknown as Uint8Array).valid).toBe(false);
  });

  it('rejects a key that is too short', () => {
    const tooShort = new Uint8Array(KYBER_PUBLICKEYBYTES - 1);
    expect(validatePublicKey(tooShort).valid).toBe(false);
    expect(validatePublicKey(tooShort).error).toMatch(/expected 1568/i);
  });

  it('rejects a key that is too long (beyond raw + 1 prefix byte)', () => {
    const tooLong = new Uint8Array(KYBER_PUBLICKEYBYTES + 2); // 1570 bytes
    expect(validatePublicKey(tooLong).valid).toBe(false);
  });

  it('accepts a raw FIPS-203 key (1568 bytes)', () => {
    const ok = new Uint8Array(KYBER_PUBLICKEYBYTES);
    expect(validatePublicKey(ok).valid).toBe(true);
    expect(validatePublicKey(ok).error).toBeUndefined();
  });

  it('accepts a libsignal wire-form key (1569 bytes = prefix + raw)', () => {
    const wire = new Uint8Array(KYBER_PUBLICKEYBYTES + 1);
    wire[0] = 0x08; // Kyber-1024 prefix
    expect(validatePublicKey(wire).valid).toBe(true);
  });
});

describe('signal/core/kyber — validateSecretKey', () => {
  it('rejects null/undefined', () => {
    expect(validateSecretKey(null as unknown as Uint8Array).valid).toBe(false);
    });

  it('rejects a key with the wrong length', () => {
    const wrong = new Uint8Array(KYBER_SECRETKEYBYTES - 1);
    expect(validateSecretKey(wrong).valid).toBe(false);
  });

  it('accepts a key with the correct length', () => {
    const ok = new Uint8Array(KYBER_SECRETKEYBYTES);
    expect(validateSecretKey(ok).valid).toBe(true);
  });
});

describe('signal/core/kyber — validateCiphertext', () => {
  it('rejects null/undefined', () => {
    expect(validateCiphertext(null as unknown as Uint8Array).valid).toBe(false);
  });

  it('rejects a ciphertext with the wrong length', () => {
    const wrong = new Uint8Array(KYBER_CIPHERTEXTBYTES - 1);
    expect(validateCiphertext(wrong).valid).toBe(false);
  });

  it('accepts a ciphertext with the correct length', () => {
    const ok = new Uint8Array(KYBER_CIPHERTEXTBYTES);
    expect(validateCiphertext(ok).valid).toBe(true);
  });
});

describe('signal/core/kyber — validateSharedSecret', () => {
  it('rejects null/undefined', () => {
    expect(validateSharedSecret(null as unknown as Uint8Array).valid).toBe(false);
  });

  it('rejects a secret with the wrong length', () => {
    expect(validateSharedSecret(new Uint8Array(31)).valid).toBe(false);
  });

  it('accepts a 32-byte secret', () => {
    expect(validateSharedSecret(new Uint8Array(32)).valid).toBe(true);
  });
});

describe('signal/core/kyber — publicKeysEqual', () => {
  it('returns false for different-length keys', () => {
    expect(publicKeysEqual(new Uint8Array(10), new Uint8Array(11))).toBe(false);
  });

  it('returns true for identical keys', () => {
    const a = new Uint8Array([1, 2, 3, 4, 5]);
    expect(publicKeysEqual(a, a)).toBe(true);
  });

  it('returns true for two Uint8Arrays with the same bytes', () => {
    const a = new Uint8Array([1, 2, 3]);
    const b = new Uint8Array([1, 2, 3]);
    expect(publicKeysEqual(a, b)).toBe(true);
  });

  it('returns false for two Uint8Arrays that differ at one byte', () => {
    const a = new Uint8Array([1, 2, 3]);
    const b = new Uint8Array([1, 2, 4]);
    expect(publicKeysEqual(a, b)).toBe(false);
  });
});

describe('signal/core/kyber — isKyberPublicKey / isKyberCiphertext', () => {
  it('isKyberPublicKey returns true for a 1568-byte (raw) buffer', () => {
    expect(isKyberPublicKey(new Uint8Array(KYBER_PUBLICKEYBYTES))).toBe(true);
    expect(isKyberPublicKey(new Uint8Array(100))).toBe(false);
  });

  it('isKyberPublicKey also accepts the 1569-byte wire form (prefix + raw)', () => {
    expect(isKyberPublicKey(new Uint8Array(KYBER_PUBLICKEYBYTES + 1))).toBe(true);
  });

  it('isKyberCiphertext returns true for a 1568-byte buffer', () => {
    expect(isKyberCiphertext(new Uint8Array(KYBER_CIPHERTEXTBYTES))).toBe(true);
    expect(isKyberCiphertext(new Uint8Array(100))).toBe(false);
  });

  it('both return falsy for null/undefined', () => {
    expect(isKyberPublicKey(null as unknown as Uint8Array)).toBeFalsy();
    expect(isKyberCiphertext(undefined as unknown as Uint8Array)).toBeFalsy();
  });
});

