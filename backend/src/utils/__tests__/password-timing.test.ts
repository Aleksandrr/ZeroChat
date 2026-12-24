/**
 * Unit — utils/password.ts: timingSafeDummyVerify internals (F-2).
 *
 * Companion to password.test.ts (which runs REAL argon2): here argon2 is
 * mocked so the dummy-hash CACHING and the error-swallowing contract are
 * observable deterministically. Written by mutation iteration #67 — the
 * cache-miss mutant survived the real-argon2 tests (a re-hash also fits
 * under the timing sanity ceiling).
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';

const argon2Mock = vi.hoisted(() => ({
  hash: vi.fn(async (pw: string) => `$argon2id$v=19$m=65536,p=4,t=3$mock$${pw.length}`),
  verify: vi.fn(async () => true),
  argon2id: 2,
}));

vi.mock('argon2', () => ({ default: argon2Mock }));

import { timingSafeDummyVerify } from '../password.js';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('timingSafeDummyVerify (mocked argon2)', () => {
  it('generates the dummy hash ONCE per process and reuses it', async () => {
    await timingSafeDummyVerify('first-input');
    await timingSafeDummyVerify('second-input');
    await timingSafeDummyVerify('third-input');

    expect(argon2Mock.hash).toHaveBeenCalledTimes(1);
    // The cached hash is of the FIXED dummy password with the OWASP
    // argon2id parameters (observable here — pins both the constant and
    // HASH_OPTIONS against regression to library defaults).
    expect(argon2Mock.hash).toHaveBeenCalledWith('timing-equalization-dummy-password', {
      type: 2,
      memoryCost: 65536,
      timeCost: 3,
      parallelism: 4,
    });
    // Every call still performs a full verification
    expect(argon2Mock.verify).toHaveBeenCalledTimes(3);
  });

  it('swallows hashing errors (equalization must never break the login flow)', async () => {
    argon2Mock.hash.mockRejectedValueOnce(new Error('kdf exploded'));
    await expect(timingSafeDummyVerify('any-input')).resolves.toBeUndefined();
  });

  it('swallows verification errors', async () => {
    argon2Mock.verify.mockRejectedValueOnce(new Error('verify exploded'));
    await expect(timingSafeDummyVerify('any-input')).resolves.toBeUndefined();
  });
});
