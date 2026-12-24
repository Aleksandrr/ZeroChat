/**
 * Unit tests for Identity Proof-of-Possession verification
 * (services/identity-pop.ts).
 *
 * The verifier runs the exact libsignal WASM build the browser client
 * signs with (@getmaapp/signal-wasm 0.109.1, XEd25519 over X25519), so
 * these tests generate real signatures with the same primitives and
 * check the full accept/reject matrix of checkPublishPoP, plus the
 * empirical signature formats (SPK and Kyber prekey sigs cover exactly
 * the prekey's public key bytes).
 */

import { beforeAll, describe, expect, it } from 'vitest';
import {
  WasmPrivateKey,
  WasmIdentityKeyPair,
  WasmInMemSignedPreKeyStore,
  WasmInMemKyberPreKeyStore,
  generateSignedPreKey,
  generateKyberPreKey,
  signWithIdentityKey,
} from '@getmaapp/signal-wasm';

import {
  buildPopChallenge,
  checkPublishPoP,
  ensureWasmInitialized,
  verifyIdentitySignatureBase64,
  verifyPreKeySignatureBase64,
} from '../identity-pop.js';

// The verifier lazily boots the libsignal WASM; tests that generate keys
// with the same wasm need it ready before the first WasmPrivateKey call.
beforeAll(() => {
  ensureWasmInitialized();
});

const b64 = (u8: Uint8Array): string => Buffer.from(u8).toString('base64');

async function makeSignedMaterial(userId: string, deviceId: number | null) {
  const priv = WasmPrivateKey.generate();
  const pub = priv.getPublicKey();
  const ikp = new WasmIdentityKeyPair(pub, priv);
  const spk = await generateSignedPreKey(1, ikp, new WasmInMemSignedPreKeyStore());
  const kpk = await generateKyberPreKey(1, ikp, new WasmInMemKyberPreKeyStore());
  const identityKeyPub = b64(pub.serialize());
  const spkPub = b64(spk.public_key);
  const challenge = buildPopChallenge(userId, deviceId, identityKeyPub, spkPub);
  const popSignature = b64(signWithIdentityKey(priv, challenge));
  return {
    priv,
    pub,
    ikp,
    identityKeyPub,
    spk,
    kpk,
    signedPreKey: { id: spk.id, pub: spkPub, sig: b64(spk.signature) },
    popSignature,
  };
}

describe('buildPopChallenge (canonical form)', () => {
  it('matches the documented wire format', () => {
    const bytes = buildPopChallenge('user-1', 7, 'IDENT', 'SPK');
    expect(Buffer.from(bytes).toString('utf8')).toBe('zc-pop-v1|user-1|7|IDENT|SPK');
  });

  it('renders null deviceId as an empty field', () => {
    const bytes = buildPopChallenge('u', null, 'A', 'B');
    expect(Buffer.from(bytes).toString('utf8')).toBe('zc-pop-v1|u||A|B');
  });
});

describe('verifyIdentitySignatureBase64', () => {
  it('accepts a genuine XEdDSA signature', async () => {
    const priv = WasmPrivateKey.generate();
    const pub = priv.getPublicKey();
    const msg = new TextEncoder().encode('hello pop');
    const sig = signWithIdentityKey(priv, msg);
    expect(verifyIdentitySignatureBase64(b64(pub.serialize()), msg, b64(sig))).toBe(true);
  });

  it('rejects a signature over different bytes', async () => {
    const priv = WasmPrivateKey.generate();
    const pub = priv.getPublicKey();
    const sig = signWithIdentityKey(priv, new TextEncoder().encode('message-a'));
    expect(
      verifyIdentitySignatureBase64(b64(pub.serialize()), new TextEncoder().encode('message-b'), b64(sig)),
    ).toBe(false);
  });

  it('rejects malformed base64 instead of throwing', () => {
    expect(verifyIdentitySignatureBase64('!!!not-base64!!!', new Uint8Array(1), 'AAA')).toBe(false);
  });
});

describe('verifyPreKeySignatureBase64 (empirical libsignal formats)', () => {
  it('SPK signature covers exactly the SPK public key bytes', async () => {
    const m = await makeSignedMaterial('u', 1);
    expect(
      verifyPreKeySignatureBase64(m.identityKeyPub, m.signedPreKey.pub, m.signedPreKey.sig),
    ).toBe(true);
    // Tampered signature must fail.
    const raw = Buffer.from(m.signedPreKey.sig, 'base64');
    raw[0] = (raw[0] ?? 0) ^ 0xff;
    expect(
      verifyPreKeySignatureBase64(m.identityKeyPub, m.signedPreKey.pub, Buffer.from(raw).toString('base64')),
    ).toBe(false);
  });

  it('Kyber prekey signature covers exactly the kyber public key bytes', async () => {
    const m = await makeSignedMaterial('u', 1);
    expect(
      verifyPreKeySignatureBase64(m.identityKeyPub, b64(m.kpk.public_key), b64(m.kpk.signature)),
    ).toBe(true);
  });
});

describe('checkPublishPoP (the gate)', () => {
  it('accepts a fully valid bundle', async () => {
    const m = await makeSignedMaterial('alice', 1);
    const res = checkPublishPoP({
      userId: 'alice',
      deviceId: 1,
      identityKeyPub: m.identityKeyPub,
      signedPreKey: m.signedPreKey,
      popSignature: m.popSignature,
    });
    expect(res.ok).toBe(true);
  });

  it('rejects a missing popSignature with POP_MISSING', async () => {
    const m = await makeSignedMaterial('alice', 1);
    const res = checkPublishPoP({
      userId: 'alice',
      deviceId: 1,
      identityKeyPub: m.identityKeyPub,
      signedPreKey: m.signedPreKey,
      popSignature: undefined,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe('POP_MISSING');
  });

  it('rejects a signature bound to another user (challenge binds userId)', async () => {
    const m = await makeSignedMaterial('bob', 1);
    const res = checkPublishPoP({
      userId: 'alice', // ← different user than the signed challenge
      deviceId: 1,
      identityKeyPub: m.identityKeyPub,
      signedPreKey: m.signedPreKey,
      popSignature: m.popSignature,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe('POP_INVALID');
  });

  it('rejects a signature bound to another deviceId', async () => {
    const m = await makeSignedMaterial('alice', 1);
    const res = checkPublishPoP({
      userId: 'alice',
      deviceId: 2, // ← different device than the signed challenge
      identityKeyPub: m.identityKeyPub,
      signedPreKey: m.signedPreKey,
      popSignature: m.popSignature,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe('POP_INVALID');
  });

  it('rejects a bundle where the SPK is swapped after signing (POP binds spk.pub)', async () => {
    const m = await makeSignedMaterial('alice', 1);
    const other = await makeSignedMaterial('alice', 1);
    const res = checkPublishPoP({
      userId: 'alice',
      deviceId: 1,
      identityKeyPub: m.identityKeyPub,
      signedPreKey: other.signedPreKey, // valid sig, but not the one signed over
      popSignature: m.popSignature,
    });
    // PoP fails first (challenge mismatch), never reaching SPK storage.
    expect(res.ok).toBe(false);
  });

  it('rejects a garbage SPK signature with SPK_SIGNATURE_INVALID', async () => {
    const m = await makeSignedMaterial('alice', 1);
    const res = checkPublishPoP({
      userId: 'alice',
      deviceId: 1,
      identityKeyPub: m.identityKeyPub,
      signedPreKey: { id: 1, pub: m.signedPreKey.pub, sig: b64(new Uint8Array(64).fill(0x41)) },
      popSignature: m.popSignature,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe('SPK_SIGNATURE_INVALID');
  });
});
