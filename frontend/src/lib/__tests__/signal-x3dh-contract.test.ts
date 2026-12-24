/**
 * X3DH module contract tests (mutation iter #68 debt: 60 no-cov + 33
 * surviving mutants, 71.6%).
 *
 * - delegation wrappers get mocked legacy clients pinning the exact call
 *   shapes (the WASM module itself is stubbed — these tests target the
 *   branching logic, not the crypto);
 * - `calculateX3DHSecret` gets an independent RFC 5869 HKDF oracle;
 * - `verifySignedPreKeySignature` gets REAL Ed25519 vectors via WebCrypto
 *   (P0-3 regression surface: this check is the anti-MITM gate of the
 *   handshake);
 * - `validatePreKeyBundle` gets the full validation matrix.
 */

import { describe, expect, it, vi } from 'vitest';

// Stub the WASM module so loadSignalModule() resolves instantly — the
// delegation tests must not depend on real WASM booting in jsdom.
vi.mock('@getmaapp/signal-wasm', () => ({
  default: vi.fn(async () => undefined),
}));

import {
  calculateX3DHSecret,
  generatePreKeyBundle,
  processPreKeyBundle,
  validatePreKeyBundle,
  verifySignedPreKeySignature,
} from '@/lib/signal/core/x3dh';
import type { PreKeyBundle } from '@/lib/signal/types';

// ==================== helpers ====================

function bundle(overrides: Partial<PreKeyBundle> = {}): PreKeyBundle {
  return {
    registrationId: 42,
    deviceId: 1,
    identityKey: new Uint8Array(33).fill(0x05),
    signedPreKeyId: 7,
    signedPreKey: new Uint8Array(33).fill(0x06),
    signedPreKeySignature: new Uint8Array(64).fill(0x07),
    ...overrides,
  };
}

/** RFC 5869 HKDF-SHA256 reference (independent implementation). */
async function hkdfReference(ikm: Uint8Array, salt: Uint8Array, info: Uint8Array, length: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', salt as unknown as BufferSource, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const prk = new Uint8Array(await crypto.subtle.sign('HMAC', key, ikm as unknown as BufferSource));
  const mac = await crypto.subtle.importKey('raw', prk as unknown as BufferSource, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const out = new Uint8Array(length);
  let t = new Uint8Array(0);
  let counter = 1;
  let offset = 0;
  while (offset < length) {
    const block = new Uint8Array(t.length + info.length + 1);
    block.set(t, 0);
    block.set(info, t.length);
    block[block.length - 1] = counter;
    const ti = new Uint8Array(await crypto.subtle.sign('HMAC', mac, block as unknown as BufferSource));
    const take = Math.min(ti.length, length - offset);
    out.set(ti.subarray(0, take), offset);
    offset += take;
    t = ti;
    counter++;
  }
  return out;
}

/** Real Ed25519 fixture: keypair + signature over an SPK. */
async function ed25519Fixture() {
  const kp = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  const spk = crypto.getRandomValues(new Uint8Array(33));
  const sig = new Uint8Array(await crypto.subtle.sign('Ed25519', kp.privateKey, spk as unknown as BufferSource));
  const rawPub = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
  const prefixedPub = new Uint8Array(33);
  prefixedPub[0] = 0x05; // libsignal DJB prefix
  prefixedPub.set(rawPub, 1);
  return { kp, spk, sig, rawPub, prefixedPub };
}

// ==================== delegation wrappers ====================

describe('x3dh — processPreKeyBundle (client delegation)', () => {
  it('null client → throws', async () => {
    await expect(processPreKeyBundle(null, 'u', 1, bundle())).rejects.toThrow('SignalClient not initialized');
  });

  it('modern client.processPreKeyBundle is preferred (3-arg call)', async () => {
    const modern = vi.fn().mockResolvedValue(undefined);
    const legacy = vi.fn().mockResolvedValue(undefined);
    const client = { processPreKeyBundle: modern, process_pre_key_bundle: legacy } as never;
    const b = bundle();
    await processPreKeyBundle(client, 'alice', 4, b);
    expect(modern).toHaveBeenCalledWith('alice', 4, b);
    expect(legacy).not.toHaveBeenCalled();
  });

  it('legacy client.process_pre_key_bundle receives the expanded 12-arg shape', async () => {
    const legacy = vi.fn().mockResolvedValue(undefined);
    const client = { process_pre_key_bundle: legacy } as never;
    const b = bundle({
      preKeyId: 41, preKey: new Uint8Array([1]),
      kyberPreKeyId: 91, kyberPreKey: new Uint8Array([2]), kyberPreKeySignature: new Uint8Array([3]),
    });
    await processPreKeyBundle(client, 'bob', 2, b);
    expect(legacy).toHaveBeenCalledWith(
      'bob', 2, 42, b.identityKey, 7, b.signedPreKey, b.signedPreKeySignature,
      41, b.preKey, 91, b.kyberPreKey, b.kyberPreKeySignature,
    );
  });

  it('client with no recognised API → silent no-op (documented fall-through)', async () => {
    const client = {} as never;
    await expect(processPreKeyBundle(client, 'u', 1, bundle())).resolves.toBeUndefined();
  });
});

describe('x3dh — generatePreKeyBundle (client delegation)', () => {
  it('null client → throws', async () => {
    await expect(generatePreKeyBundle(null, 1, 1, 1, 1)).rejects.toThrow('SignalClient not initialized');
  });

  it('modern client.generatePreKeyBundle is preferred', async () => {
    const result = bundle();
    const modern = vi.fn().mockResolvedValue(result);
    const client = { generatePreKeyBundle: modern } as never;
    await expect(generatePreKeyBundle(client, 9, 100, 200, 300)).resolves.toBe(result);
  });

  it('legacy path assembles the bundle from the five legacy calls', async () => {
    const client = {
      generate_pre_keys: vi.fn().mockReturnValue([{ public_key: new Uint8Array([0xaa]) }]),
      generate_signed_pre_key: vi.fn().mockReturnValue({ public_key: new Uint8Array([0xbb]), signature: new Uint8Array([0xcc]) }),
      generate_kyber_pre_key: vi.fn().mockReturnValue({ public_key: new Uint8Array([0xdd]), signature: new Uint8Array([0xee]) }),
      get_identity_public_key: vi.fn().mockReturnValue(new Uint8Array(33).fill(0x05)),
      get_registration_id: vi.fn().mockReturnValue(321),
    } as never;
    const generated = await generatePreKeyBundle(client, 5, 101, 202, 303);
    expect(generated.registrationId).toBe(321);
    expect(generated.deviceId).toBe(5);
    expect(Array.from(generated.identityKey)).toEqual(Array.from(new Uint8Array(33).fill(0x05)));
    expect(Array.from(generated.signedPreKey)).toEqual([0xbb]);
    expect(Array.from(generated.signedPreKeySignature)).toEqual([0xcc]);
    expect(generated.signedPreKeyId).toBe(202);
    expect(Array.from(generated.preKey!)).toEqual([0xaa]);
    expect(generated.preKeyId).toBe(101);
    expect(Array.from(generated.kyberPreKey!)).toEqual([0xdd]);
    expect(generated.kyberPreKeyId).toBe(303);
    expect(Array.from(generated.kyberPreKeySignature!)).toEqual([0xee]);
  });

  it('legacy client missing any of the five APIs → throws', async () => {
    const incomplete = {
      generate_pre_keys: vi.fn(),
      // generate_signed_pre_key missing
      generate_kyber_pre_key: vi.fn(),
      get_identity_public_key: vi.fn(),
      get_registration_id: vi.fn(),
    } as never;
    await expect(generatePreKeyBundle(incomplete, 1, 1, 1, 1)).rejects.toThrow(/generate_pre_keys & co/);
  });
});

// ==================== pure crypto ====================

describe('x3dh — calculateX3DHSecret (RFC 5869 oracle)', () => {
  it('matches the independent HKDF reference (without one-time prekey)', async () => {
    const ik = crypto.getRandomValues(new Uint8Array(33));
    const ek = crypto.getRandomValues(new Uint8Array(33));
    const ikB = crypto.getRandomValues(new Uint8Array(33));
    const spkB = crypto.getRandomValues(new Uint8Array(33));
    const secret = await calculateX3DHSecret(ik, ek, ikB, spkB);
    const reference = await hkdfReference(
      new Uint8Array([...ik, ...ek, ...ikB, ...spkB]),
      new Uint8Array(32),
      new TextEncoder().encode('ZeroChat_X3DH'),
      32,
    );
    expect(Array.from(secret)).toEqual(Array.from(reference));
  });

  it('the optional one-time prekey changes the derived secret', async () => {
    const ik = crypto.getRandomValues(new Uint8Array(33));
    const ek = crypto.getRandomValues(new Uint8Array(33));
    const ikB = crypto.getRandomValues(new Uint8Array(33));
    const spkB = crypto.getRandomValues(new Uint8Array(33));
    const otp = crypto.getRandomValues(new Uint8Array(33));
    const withOtp = await calculateX3DHSecret(ik, ek, ikB, spkB, otp);
    const withoutOtp = await calculateX3DHSecret(ik, ek, ikB, spkB);
    expect(withOtp.length).toBe(32);
    expect(Array.from(withOtp)).not.toEqual(Array.from(withoutOtp));
  });
});

// ==================== validation ====================

describe('x3dh — validatePreKeyBundle (matrix)', () => {
  it('accepts a complete bundle', () => {
    expect(validatePreKeyBundle(bundle()).valid).toBe(true);
  });

  it('rejects registrationId 0 and negative', () => {
    expect(validatePreKeyBundle(bundle({ registrationId: 0 })).errors).toContain('Invalid registration ID');
    expect(validatePreKeyBundle(bundle({ registrationId: -5 })).errors).toContain('Invalid registration ID');
  });

  it('rejects empty identity / signed prekey / signature', () => {
    expect(validatePreKeyBundle(bundle({ identityKey: new Uint8Array(0) })).errors).toContain('Missing identity key');
    expect(validatePreKeyBundle(bundle({ signedPreKey: new Uint8Array(0) })).errors).toContain('Missing signed pre-key');
    expect(validatePreKeyBundle(bundle({ signedPreKeySignature: new Uint8Array(0) })).errors).toContain('Missing signed pre-key signature');
  });

  it('optional prekeys must carry IDs when present', () => {
    expect(validatePreKeyBundle(bundle({ preKey: new Uint8Array([1]) })).errors).toContain('Pre-key present but missing ID');
    expect(validatePreKeyBundle(bundle({ kyberPreKey: new Uint8Array([1]) })).errors).toContain('Kyber pre-key present but missing ID');
    // With IDs → no complaints about them.
    const ok = validatePreKeyBundle(bundle({ preKey: new Uint8Array([1]), preKeyId: 9, kyberPreKey: new Uint8Array([1]), kyberPreKeyId: 8 }));
    expect(ok.valid).toBe(true);
  });

  it('accumulates every error class at once', () => {
    const result = validatePreKeyBundle(bundle({
      registrationId: 0,
      identityKey: new Uint8Array(0),
      signedPreKey: new Uint8Array(0),
      signedPreKeySignature: new Uint8Array(0),
      preKey: new Uint8Array([1]),
      kyberPreKey: new Uint8Array([1]),
    }));
    expect(result.valid).toBe(false);
    expect(result.errors).toHaveLength(6);
  });
});

// ==================== Ed25519 verification (P0-3 surface) ====================

describe('x3dh — verifySignedPreKeySignature (real Ed25519)', () => {
  it('accepts a genuine signature with the 33-byte prefixed identity key', async () => {
    const f = await ed25519Fixture();
    await expect(verifySignedPreKeySignature(f.prefixedPub, f.spk, f.sig)).resolves.toBe(true);
  });

  it('accepts the same signature with the 32-byte raw identity key', async () => {
    const f = await ed25519Fixture();
    await expect(verifySignedPreKeySignature(f.rawPub, f.spk, f.sig)).resolves.toBe(true);
  });

  it('rejects a tampered signature (bit-flip)', async () => {
    const f = await ed25519Fixture();
    const tampered = new Uint8Array(f.sig);
    tampered[0] = (tampered[0] ?? 0) ^ 0x01;
    await expect(verifySignedPreKeySignature(f.prefixedPub, f.spk, tampered)).resolves.toBe(false);
  });

  it('rejects a signature made under a different identity key', async () => {
    const f = await ed25519Fixture();
    const other = await ed25519Fixture();
    await expect(verifySignedPreKeySignature(other.prefixedPub, f.spk, f.sig)).resolves.toBe(false);
  });

  it('rejects a signature over different data', async () => {
    const f = await ed25519Fixture();
    const otherSpk = crypto.getRandomValues(new Uint8Array(33));
    await expect(verifySignedPreKeySignature(f.prefixedPub, otherSpk, f.sig)).resolves.toBe(false);
  });

  it('fails closed on malformed input lengths', async () => {
    const f = await ed25519Fixture();
    // Identity key of 31 bytes (after prefix-strip attempt).
    await expect(verifySignedPreKeySignature(new Uint8Array(31), f.spk, f.sig)).resolves.toBe(false);
    // Identity key of 34 bytes.
    await expect(verifySignedPreKeySignature(new Uint8Array(34), f.spk, f.sig)).resolves.toBe(false);
    // Signature of 63 bytes.
    await expect(verifySignedPreKeySignature(f.prefixedPub, f.spk, f.sig.subarray(0, 63))).resolves.toBe(false);
    // Signature of 65 bytes.
    await expect(verifySignedPreKeySignature(f.prefixedPub, f.spk, new Uint8Array(65))).resolves.toBe(false);
    // Empty inputs.
    await expect(verifySignedPreKeySignature(new Uint8Array(0), f.spk, f.sig)).resolves.toBe(false);
    await expect(verifySignedPreKeySignature(f.prefixedPub, new Uint8Array(0), f.sig)).resolves.toBe(false);
    await expect(verifySignedPreKeySignature(f.prefixedPub, f.spk, new Uint8Array(0))).resolves.toBe(false);
  });
});
