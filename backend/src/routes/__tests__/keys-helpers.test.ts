/**
 * Unit — routes/keys-helpers.ts: public-key shape validators + security
 * rate-limit presets.
 *
 * Gap found by the mutation-iteration inventory (plan 007, «mutator»):
 * isPublicKey / isPqPublicKey were exercised only through the (slow, real-DB)
 * keys integration suite, so their boundary conditions had no fast,
 * mutation-visible coverage. The rate-limit presets are exported constants —
 * a public contract (prekey-drain DoS budget, see SECURITY comment in the
 * module), so asserting them pins the security budget in review.
 */
import { describe, expect, it } from 'vitest';

import {
  isPublicKey,
  isPqPublicKey,
  keysPublishRateLimit,
  keysBundleRateLimit,
} from '../keys-helpers.js';

const b64 = (n: number, first = 0x05): string =>
  Buffer.from(Array.from({ length: n }, (_, i) => first + (i % 251))).toString('base64');

describe('isPublicKey (X25519, 33 bytes)', () => {
  it('accepts a 33-byte 0x05-prefixed key', () => {
    expect(isPublicKey(b64(33))).toBe(true);
  });

  it('requires the 0x05 DJB prefix, not just the 33-byte length', () => {
    // Hardening (mutation iteration #67): the docblock always promised the
    // 0x05 prefix, but the check was length-only. All libsignal X25519
    // public keys serialize as 0x05 || 32 bytes, so a 33-byte buffer
    // without the prefix is not a valid key shape.
    expect(isPublicKey(b64(33, 0x42))).toBe(false);
  });

  it('rejects shorter and longer keys', () => {
    expect(isPublicKey(b64(32))).toBe(false);
    expect(isPublicKey(b64(34))).toBe(false);
    expect(isPublicKey(b64(1568))).toBe(false);
  });

  it('rejects garbage input (fail-closed)', () => {
    expect(isPublicKey('')).toBe(false);
    expect(isPublicKey('not base64 @@@')).toBe(false);
  });
});

describe('isPqPublicKey (Kyber, [800, 4096] bytes)', () => {
  it('accepts Kyber-768 (1184) and Kyber-1024 (1568) sizes', () => {
    expect(isPqPublicKey(b64(1184))).toBe(true);
    expect(isPqPublicKey(b64(1568))).toBe(true);
  });

  it('enforces both bounds exactly', () => {
    expect(isPqPublicKey(b64(799))).toBe(false);
    expect(isPqPublicKey(b64(800))).toBe(true);
    expect(isPqPublicKey(b64(4096))).toBe(true);
    expect(isPqPublicKey(b64(4097))).toBe(false);
  });

  it('rejects X25519-sized keys and garbage (fail-closed)', () => {
    expect(isPqPublicKey(b64(33))).toBe(false);
    expect(isPqPublicKey('')).toBe(false);
  });
});

describe('rate-limit presets (security budget contract)', () => {
  it('caps key publication at 10/min', () => {
    expect(keysPublishRateLimit.max).toBe(10);
    expect(keysPublishRateLimit.timeWindow).toBe('1 minute');
  });

  it('caps the PQXDH bundle fetch (prekey-drain DoS) at 20/min', () => {
    expect(keysBundleRateLimit.max).toBe(20);
    expect(keysBundleRateLimit.timeWindow).toBe('1 minute');
  });

  it('keys the bundle limit per (requester, target) pair', () => {
    const gen = keysBundleRateLimit.keyGenerator;
    const req = {
      user: { userId: 'user-1' },
      params: { userId: 'target-9' },
      ip: '127.0.0.1',
    } as never;
    expect(gen(req)).toBe('user-1:target-9');
    // Unauthenticated requester degrades to IP, missing target to empty tail.
    expect(gen({ ip: '10.0.0.1', params: {} } as never)).toBe('10.0.0.1:');
  });
});
