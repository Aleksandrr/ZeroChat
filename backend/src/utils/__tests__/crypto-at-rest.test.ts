/**
 * Unit — utils/crypto-at-rest.ts: AES-256-GCM at-rest column encryption.
 *
 * Strengthened by mutation iteration #67 (plan 007 «mutator»): the
 * avatar-level wrapper tests only roundtripped the happy path, leaving the
 * envelope error branches, idempotence guard, prefix semantics and the
 * env-resolution contract invisible to mutations. Every test here kills a
 * concrete surviving mutant family (see the iteration triage).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCipheriv, randomBytes, scryptSync } from 'node:crypto';

import { encryptAtRest, decryptAtRest, isEncrypted } from '../crypto-at-rest.js';

const SALT_HEX = '0123456789abcdef0123456789abcdef';

/** Fresh module instance under a controlled environment. */
async function freshModule(env: Record<string, string>): Promise<typeof import('../crypto-at-rest.js')> {
  vi.resetModules();
  const prev: Record<string, string | undefined> = {};
  for (const k of ['ENCRYPTION_KEY', 'ENCRYPTION_SALT', 'NODE_ENV']) {
    prev[k] = process.env[k];
    if (k in env) process.env[k] = env[k];
    else delete process.env[k];
  }
  try {
    return await import('../crypto-at-rest.js');
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe('encryptAtRest / decryptAtRest roundtrip', () => {
  it('roundtrips non-empty plaintext through the enc:v1: envelope', () => {
    const stored = encryptAtRest('hello, залоченный мир! 🌍');
    expect(stored.startsWith('enc:v1:')).toBe(true);
    expect(decryptAtRest(stored)).toBe('hello, залоченный мир! 🌍');
  });

  it('is idempotent: encrypting an encrypted value returns it unchanged', () => {
    const once = encryptAtRest('secret');
    expect(encryptAtRest(once)).toBe(once);
  });

  it('passes empty plaintext through untouched (documented guard)', () => {
    expect(encryptAtRest('')).toBe('');
    expect(decryptAtRest('')).toBe('');
  });

  it('produces unique IVs: two encryptions of the same plaintext differ', () => {
    expect(encryptAtRest('same')).not.toBe(encryptAtRest('same'));
  });

  it('emits a 5-part envelope: enc, v1, salt-hex, iv-hex, combined-hex', () => {
    const stored = encryptAtRest('x');
    const parts = stored.split(':');
    expect(parts).toHaveLength(5);
    expect(parts[0]).toBe('enc');
    expect(parts[1]).toBe('v1');
    expect(parts[2]).toMatch(/^[0-9a-f]+$/); // salt hex (env or dev fallback)
    expect(parts[3]).toMatch(/^[0-9a-f]{24}$/); // 12-byte GCM IV
    expect(parts[4]!.length).toBeGreaterThanOrEqual(32); // ct + 16-byte tag
  });
});

describe('decryptAtRest error branches (loud-fail contract)', () => {
  it('passes non-encrypted values through as-is (pre-migration data)', () => {
    expect(decryptAtRest('plain-legacy-value')).toBe('plain-legacy-value');
  });

  it('rejects a malformed envelope (wrong number of parts)', () => {
    expect(() => decryptAtRest('enc:v1:onlytwo')).toThrow('malformed ciphertext');
  });

  it('rejects an envelope with empty iv or ciphertext fields', () => {
    expect(() => decryptAtRest(`enc:v1:${SALT_HEX}::deadbeef`)).toThrow('malformed ciphertext');
    expect(() => decryptAtRest(`enc:v1:${SALT_HEX}:aabbccddeeff:`)).toThrow('malformed ciphertext');
  });

  it('rejects a 4-part envelope (extra colon field) as malformed, not truncated', () => {
    // With a stray extra field the parts.length !== 3 guard must fire
    // BEFORE the iv/ciphertext emptiness check — a mutant that skips it
    // would report a different (wrong) error class.
    expect(() => decryptAtRest(`enc:v1:${SALT_HEX}:aabb:cccc:dddd`)).toThrow('malformed ciphertext');
  });

  it('rejects a truncated ciphertext (< 16 bytes: no room for the auth tag)', () => {
    const short = Buffer.from('a'.repeat(15), 'utf8').toString('hex');
    expect(() => decryptAtRest(`enc:v1:${SALT_HEX}:aabbccddeeff:${short}`)).toThrow('truncated ciphertext');
  });

  it('treats exactly 16 bytes as tag-only (not truncated) and fails the integrity check', () => {
    // 16 bytes = empty ciphertext + full tag. It must NOT report
    // "truncated" — it proceeds to GCM verification and fails loudly.
    const tagOnly = Buffer.from('a'.repeat(16), 'utf8').toString('hex');
    expect(() => decryptAtRest(`enc:v1:${SALT_HEX}:aabbccddeeff:${tagOnly}`)).toThrow(
      'integrity check failed',
    );
  });

  it('rejects a tampered ciphertext with an integrity error, never returns raw bytes', () => {
    const stored = encryptAtRest('top secret');
    const parts = stored.split(':');
    // parts: [enc, v1, salt, iv, combined]
    const combined = Buffer.from(parts[4]!, 'hex');
    combined[0]! ^= 0xff; // flip one ciphertext bit
    const rebuilt = `enc:v1:${parts[2]}:${parts[3]}:${combined.toString('hex')}`;
    expect(() => decryptAtRest(rebuilt)).toThrow('integrity check failed');
  });

  it('rejects a valid-shape envelope encrypted under a DIFFERENT key', async () => {
    const foreign = await freshModule({ ENCRYPTION_KEY: 'another-32-character-key!!', ENCRYPTION_SALT: SALT_HEX });
    const foreignBlob = foreign.encryptAtRest('other-key secret');
    expect(() => decryptAtRest(foreignBlob)).toThrow('integrity check failed');
  });
});

describe('isEncrypted', () => {
  it('recognises only strings with the enc:v1: prefix', () => {
    expect(isEncrypted(encryptAtRest('x'))).toBe(true);
    expect(isEncrypted('enc:v1:partial')).toBe(true);
    expect(isEncrypted('plain')).toBe(false);
    expect(isEncrypted('')).toBe(false);
  });

  it('returns false for non-string values (typeof guard)', () => {
    expect(isEncrypted(undefined as unknown as string)).toBe(false);
    expect(isEncrypted(null as unknown as string)).toBe(false);
    expect(isEncrypted(42 as unknown as string)).toBe(false);
  });
});

describe('env resolution contract (fail-closed in production)', () => {
  it('throws at import time when ENCRYPTION_SALT is not 32 hex chars', async () => {
    await expect(
      freshModule({ ENCRYPTION_SALT: 'xyz', ENCRYPTION_KEY: 'k'.repeat(32) }),
    ).rejects.toThrow('ENCRYPTION_SALT must be 32 hex chars');
  });

  it('throws at import time in production without ENCRYPTION_KEY', async () => {
    await expect(freshModule({ NODE_ENV: 'production' })).rejects.toThrow(
      'ENCRYPTION_KEY must be set in production',
    );
  });

  it('throws at import time in production without ENCRYPTION_SALT (key set)', async () => {
    await expect(
      freshModule({ NODE_ENV: 'production', ENCRYPTION_KEY: 'k'.repeat(32) }),
    ).rejects.toThrow('ENCRYPTION_SALT must be set in production');
  });

  it('accepts a valid 32-hex salt and uses env key/salt for real (cross-instance check)', async () => {
    const custom = await freshModule({ ENCRYPTION_KEY: 'custom-key-32-chars-aaaaaaaaaaa', ENCRYPTION_SALT: SALT_HEX });
    const blob = custom.encryptAtRest('env-driven');
    expect(custom.decryptAtRest(blob)).toBe('env-driven');
    // The default-instance key is different → its decrypt must fail loudly.
    expect(() => decryptAtRest(blob)).toThrow('integrity check failed');
  });

  it('rejects a 33-char salt that merely ENDS with 32 hex chars (anchored ^)', async () => {
    await expect(
      freshModule({ ENCRYPTION_SALT: `g${'a'.repeat(32)}`, ENCRYPTION_KEY: 'k'.repeat(32) }),
    ).rejects.toThrow('ENCRYPTION_SALT must be 32 hex chars');
  });

  it('rejects a 33-char salt that merely STARTS with 32 hex chars (anchored $)', async () => {
    await expect(
      freshModule({ ENCRYPTION_SALT: `${'a'.repeat(32)}g`, ENCRYPTION_KEY: 'k'.repeat(32) }),
    ).rejects.toThrow('ENCRYPTION_SALT must be 32 hex chars');
  });

  it('dev fallbacks match an INDEPENDENT implementation of the documented derivation', async () => {
    // Oracle: encrypt with plain node:crypto using the documented dev
    // fallbacks (key string + salt string + scrypt N=16384/r=8/p=1) and
    // prove the module can decrypt it. Pins the fallback VALUES and the
    // KDF parameters — a mutant that changes any of them fails here.
    const inst = await freshModule({});
    const key = scryptSync(
      'dev-encryption-key-change-in-production',
      Buffer.from('zerochat-dev-salt-v1', 'utf8'),
      32,
      { N: 16384, r: 8, p: 1 },
    );
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const ct = Buffer.concat([cipher.update('oracle plaintext', 'utf8'), cipher.final()]);
    const combined = Buffer.concat([ct, cipher.getAuthTag()]);
    const saltHex = Buffer.from('zerochat-dev-salt-v1', 'utf8').toString('hex');
    const envelope = `enc:v1:${saltHex}:${iv.toString('hex')}:${combined.toString('hex')}`;
    expect(inst.decryptAtRest(envelope)).toBe('oracle plaintext');
  });
});
