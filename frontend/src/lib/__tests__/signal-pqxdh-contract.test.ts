/**
 * PQXDH module contract tests (mutation iter #68 debt: 97 no-cov mutants).
 *
 * The pure-crypto functions get REAL reference oracles (RFC 5869 HKDF and
 * SHA-512 implemented independently via WebCrypto), the legacy-client
 * wrappers get mock clients that pin the exact call shapes, and the
 * validators get full size-matrices including the libsignal wire form.
 */

import { describe, expect, it, vi } from 'vitest';

import type { LegacySignalClient } from '@/lib/signal/core/legacy-client';
import {
  deriveHybridSecret,
  derivePQXDHSecret,
  exportKyberPreKey,
  generateKyberKeyPair,
  generateKyberPreKey,
  importKyberPreKey,
  KYBER_CONSTANTS,
  kyberDecapsulate,
  kyberEncapsulate,
  processPQXDHBundle,
  validateKyberCiphertext,
  validateKyberPreKey,
} from '@/lib/signal/core/pqxdh';
import type { PreKeyBundle } from '@/lib/signal/types';

// ==================== reference oracles (independent of the module) ====

/** RFC 5869 HKDF via raw WebCrypto HMAC — mirrors what deriveHybridSecret
 *  MUST produce: HKDF-SHA256(ikm, salt=32 zero bytes, info, 32). */
async function hkdfReference(ikm: Uint8Array, info: Uint8Array, length: number): Promise<Uint8Array> {
  const salt = new Uint8Array(32); // deriveHybridSecret pins a zero salt
  const key = await crypto.subtle.importKey('raw', salt as unknown as BufferSource, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const prk = new Uint8Array(await crypto.subtle.sign('HMAC', key, ikm as unknown as BufferSource));
  const mac = await crypto.subtle.importKey('raw', prk, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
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

function bundle(overrides: Partial<PreKeyBundle> = {}): PreKeyBundle {
  return {
    registrationId: 17,
    deviceId: 3,
    identityKey: new Uint8Array(33).fill(0x05),
    signedPreKeyId: 7,
    signedPreKey: new Uint8Array(33).fill(0x06),
    signedPreKeySignature: new Uint8Array(64).fill(0x07),
    ...overrides,
  };
}

/** Minimal legacy-client double with spies. */
type MockedClient = LegacySignalClient & {
  process_pre_key_bundle: ReturnType<typeof vi.fn>;
  generate_kyber_pre_key: ReturnType<typeof vi.fn>;
  export_kyber_pre_key: ReturnType<typeof vi.fn>;
  import_kyber_pre_key: ReturnType<typeof vi.fn>;
};

function mockClient(overrides: Partial<MockedClient> = {}): MockedClient {
  return {
    process_pre_key_bundle: vi.fn(),
    generate_kyber_pre_key: vi.fn(),
    export_kyber_pre_key: vi.fn(),
    import_kyber_pre_key: vi.fn(),
    ...overrides,
  } as unknown as MockedClient;
}

// ==================== tests ====================

describe('pqxdh — deprecated Kyber stubs fail loudly (P0-4 pattern)', () => {
  it('generateKyberKeyPair throws', async () => {
    await expect(generateKyberKeyPair()).rejects.toThrow(/signal-wasm/);
  });
  it('kyberEncapsulate throws', async () => {
    await expect(kyberEncapsulate(new Uint8Array(1568))).rejects.toThrow(/signal-wasm/);
  });
  it('kyberDecapsulate throws', async () => {
    await expect(kyberDecapsulate(new Uint8Array(32), new Uint8Array(1568))).rejects.toThrow(/signal-wasm/);
  });
});

describe('pqxdh — processPQXDHBundle', () => {
  it('null client → throws', async () => {
    await expect(processPQXDHBundle(null, 'u', 1, bundle())).rejects.toThrow('SignalClient not initialized');
  });

  it('kyber pre-key present but ID missing → throws', async () => {
    const client = mockClient();
    await expect(
      processPQXDHBundle(client, 'u', 1, bundle({ kyberPreKey: new Uint8Array(1569) })),
    ).rejects.toThrow('Kyber pre-key missing ID');
  });

  it('kyber pre-key present but signature missing → throws', async () => {
    const client = mockClient();
    await expect(
      processPQXDHBundlerWithSig(client),
    ).rejects.toThrow('Kyber pre-key missing signature');
    async function processPQXDHBundlerWithSig(c: LegacySignalClient): Promise<void> {
      return processPQXDHBundle(c, 'u', 1, bundle({
        kyberPreKeyId: 5,
        kyberPreKey: new Uint8Array(1569),
        // kyberPreKeySignature deliberately absent
      }));
    }
  });

  it('client without the legacy API → throws', async () => {
    const client = mockClient();
    (client as unknown as Record<string, unknown>).process_pre_key_bundle = undefined;
    await expect(processPQXDHBundle(client, 'u', 1, bundle())).rejects.toThrow(/process_pre_key_bundle/);
  });

  it('happy path: passes every bundle field through, empty-array fallbacks included', async () => {
    const client = mockClient();
    const b = bundle({
      preKeyId: 41,
      preKey: new Uint8Array([9, 9]),
      kyberPreKeyId: 91,
      kyberPreKey: new Uint8Array(1569).fill(0x08),
      kyberPreKeySignature: new Uint8Array(64).fill(0x09),
    });
    await processPQXDHBundle(client, 'alice', 2, b);
    expect(client.process_pre_key_bundle).toHaveBeenCalledTimes(1);
    expect(client.process_pre_key_bundle).toHaveBeenCalledWith(
      'alice', 2, 17,
      b.identityKey, 7, b.signedPreKey, b.signedPreKeySignature,
      41, b.preKey, 91, b.kyberPreKey, b.kyberPreKeySignature,
    );
  });

  it('bundle without optional keys → 0 / empty-array fallbacks are used', async () => {
    const client = mockClient();
    const b = bundle(); // no preKey / kyber fields
    await processPQXDHBundle(client, 'bob', 1, b);
    const args = client.process_pre_key_bundle.mock.calls[0] as unknown[];
    expect(args[7]).toBe(0);            // preKeyId ?? 0
    expect(args[8]).toEqual(new Uint8Array(0)); // preKey ?? []
    expect(args[9]).toBe(0);            // kyberPreKeyId ?? 0
    expect(args[10]).toEqual(new Uint8Array(0)); // kyberPreKey ?? []
    expect(args[11]).toEqual(new Uint8Array(0)); // signature ?? []
  });
});

describe('pqxdh — deriveHybridSecret (RFC 5869 oracle)', () => {
  it('matches an independent HKDF-SHA256 reference computation', async () => {
    const classical = crypto.getRandomValues(new Uint8Array(32));
    const kyber = crypto.getRandomValues(new Uint8Array(32));
    const info = new TextEncoder().encode('ZeroChat_PQXDH');

    const derived = await deriveHybridSecret(classical, kyber);
    const reference = await hkdfReference(
      new Uint8Array([...classical, ...kyber]), info, 32,
    );
    expect(Array.from(derived)).toEqual(Array.from(reference));
  });

  it('deterministic for the same inputs, different when inputs differ', async () => {
    const a = await deriveHybridSecret(new Uint8Array(32).fill(1), new Uint8Array(32).fill(2));
    const b = await deriveHybridSecret(new Uint8Array(32).fill(1), new Uint8Array(32).fill(2));
    const c = await deriveHybridSecret(new Uint8Array(32).fill(1), new Uint8Array(32).fill(3));
    expect(Array.from(a)).toEqual(Array.from(b));
    expect(Array.from(a)).not.toEqual(Array.from(c));
    expect(a.length).toBe(32);
  });
});

describe('pqxdh — derivePQXDHSecret (SHA-512 oracle)', () => {
  it('matches SHA-512(concat).slice(0,32) for non-uniform lengths', async () => {
    const x3dh = crypto.getRandomValues(new Uint8Array(31));
    const ct = crypto.getRandomValues(new Uint8Array(1568));
    const ks = crypto.getRandomValues(new Uint8Array(33));
    const concat = new Uint8Array([...x3dh, ...ct, ...ks]);
    const reference = new Uint8Array(await crypto.subtle.digest('SHA-512', concat)).slice(0, 32);
    expect(Array.from(await derivePQXDHSecret(x3dh, ct, ks))).toEqual(Array.from(reference));
  });
});

describe('pqxdh — legacy Kyber pre-key wrappers', () => {
  it('generateKyberPreKey: null client throws; maps the legacy shape', async () => {
    await expect(generateKyberPreKey(null)).rejects.toThrow('SignalClient not initialized');

    const legacy = { id: 12, public_key: new Uint8Array(1569), signature: new Uint8Array(64), record: new Uint8Array(32) };
    const client = mockClient();
    client.generate_kyber_pre_key.mockReturnValue(legacy);
    const key = await generateKyberPreKey(client);
    expect(key.id).toBe(12);
    expect(key.publicKey).toBe(legacy.public_key);
    expect(key.signature).toBe(legacy.signature);
    expect(key.record).toBe(legacy.record);
  });

  it('generateKyberPreKey without the API throws', async () => {
    const client = mockClient();
    (client as unknown as Record<string, unknown>).generate_kyber_pre_key = undefined;
    await expect(generateKyberPreKey(client)).rejects.toThrow(/generate_kyber_pre_key/);
  });

  it('exportKyberPreKey: null/no-API → null; otherwise passthrough', async () => {
    expect(await exportKyberPreKey(null, 1)).toBeNull();
    const noApi = mockClient();
    (noApi as unknown as Record<string, unknown>).export_kyber_pre_key = undefined;
    expect(await exportKyberPreKey(noApi, 1)).toBeNull();

    const bytes = new Uint8Array(64);
    const client = mockClient();
    client.export_kyber_pre_key.mockReturnValue(bytes);
    expect(await exportKyberPreKey(client, 77)).toBe(bytes);
    expect(client.export_kyber_pre_key).toHaveBeenCalledWith(77);
  });

  it('importKyberPreKey: null/no-API → throw; otherwise awaited', async () => {
    await expect(importKyberPreKey(null, 1, new Uint8Array(4))).rejects.toThrow(/not supported/);
    const noApi = mockClient();
    (noApi as unknown as Record<string, unknown>).import_kyber_pre_key = undefined;
    await expect(importKyberPreKey(noApi, 1, new Uint8Array(4))).rejects.toThrow(/not supported/);

    const client = mockClient();
    client.import_kyber_pre_key.mockResolvedValue(undefined);
    await expect(importKyberPreKey(client, 5, new Uint8Array(4))).resolves.toBeUndefined();
    expect(client.import_kyber_pre_key).toHaveBeenCalledWith(5, new Uint8Array(4));
  });
});

describe('pqxdh — validators (ML-KEM-1024 size matrix)', () => {
  it('accepts the 1568-byte raw and 1569-byte wire-form public keys', () => {
    const sig = new Uint8Array(64);
    expect(validateKyberPreKey(new Uint8Array(1568), sig).valid).toBe(true);
    expect(validateKyberPreKey(new Uint8Array(1569), sig).valid).toBe(true);
  });

  it('rejects wrong sizes with a self-describing error', () => {
    const result = validateKyberPreKey(new Uint8Array(1184), new Uint8Array(64));
    expect(result.valid).toBe(false);
    expect(result.errors[0]).toContain('1568');
    expect(result.errors[0]).toContain('1569');
    expect(result.errors[0]).toContain('1184');
  });

  it('rejects a missing/empty signature', () => {
    const key = new Uint8Array(1568);
    expect(validateKyberPreKey(key, new Uint8Array(0)).errors).toContain('Missing Kyber signature');
  });

  it('accumulates both error classes at once', () => {
    const result = validateKyberPreKey(new Uint8Array(10), new Uint8Array(0));
    expect(result.errors).toHaveLength(2);
    expect(result.valid).toBe(false);
  });

  it('validateKyberCiphertext: exactly 1568 bytes', () => {
    expect(validateKyberCiphertext(new Uint8Array(1568))).toBe(true);
    expect(validateKyberCiphertext(new Uint8Array(1567))).toBe(false);
    expect(validateKyberCiphertext(new Uint8Array(1569))).toBe(false);
    expect(validateKyberCiphertext(new Uint8Array(0))).toBe(false);
  });

  it('KYBER_CONSTANTS pin the FIPS 203 ML-KEM-1024 sizes (P0-2 regression)', () => {
    expect(KYBER_CONSTANTS.PUBLIC_KEY_SIZE).toBe(1568);
    expect(KYBER_CONSTANTS.PUBLIC_KEY_WIRE_SIZE).toBe(1569);
    expect(KYBER_CONSTANTS.CIPHERTEXT_SIZE).toBe(1568);
    expect(KYBER_CONSTANTS.SHARED_SECRET_SIZE).toBe(32);
  });
});
