/**
 * `apiBundleToPreKeyBundle` contract tests — the wire→Signal converter for
 * prekey bundles (mutation iter #68 debt: 19 mutants at 0% coverage).
 *
 * The converter is pure (base64 decode + field mapping); tests pin the
 * exact wire-shape mapping including the optional-key fallbacks, so a
 * schema drift on either side fails here instead of in a live session.
 */

import { describe, expect, it } from 'vitest';

import {
  apiBundleToPreKeyBundle,
  type ApiPreKeyBundle,
  base64ToUint8Array,
} from '../signal/utils/bundle-converter';

// base64 vectors (decoded with Buffer.from, not by hand):
// 'AQIDBAU' → [1,2,3,4,5], 'Bgcs' → [6,7,44], 'CAsM' → [8,11,12],
// 'DQ4P' → [13,14,15], 'EBIRCg==' → [16,18,17,10], 'EwsU' → [19,11,20].
const IDENTITY_B64 = 'AQIDBAU';
const SPK_B64 = 'Bgcs';
const SPK_SIG_B64 = 'CAsM';
const OTP_B64 = 'DQ4P';
const KYBER_B64 = 'EBIRCg==';
const KYBER_SIG_B64 = 'EwsU';

function fullBundle(): ApiPreKeyBundle {
  return {
    identityKeyPub: IDENTITY_B64,
    signedPreKey: { id: 7, pub: SPK_B64, sig: SPK_SIG_B64 },
    oneTimeEcPreKey: { id: 41, pub: OTP_B64 },
    oneTimePqPreKey: { id: 91, pub: KYBER_B64, sig: KYBER_SIG_B64 },
  };
}

describe('apiBundleToPreKeyBundle', () => {
  it('maps every field of a full bundle (wire → Signal shape)', () => {
    const b = apiBundleToPreKeyBundle(fullBundle());
    expect(Array.from(b.identityKey)).toEqual([1, 2, 3, 4, 5]);
    expect(b.signedPreKeyId).toBe(7);
    expect(Array.from(b.signedPreKey)).toEqual([6, 7, 44]);
    expect(Array.from(b.signedPreKeySignature)).toEqual([8, 11, 12]);
    expect(b.preKeyId).toBe(41);
    expect(Array.from(b.preKey!)).toEqual([13, 14, 15]);
    expect(b.kyberPreKeyId).toBe(91);
    expect(Array.from(b.kyberPreKey!)).toEqual([16, 18, 17, 10]);
    expect(Array.from(b.kyberPreKeySignature!)).toEqual([19, 11, 20]);
  });

  it('defaults registrationId/deviceId to 0 (caller fills them)', () => {
    const b = apiBundleToPreKeyBundle(fullBundle());
    expect(b.registrationId).toBe(0);
    expect(b.deviceId).toBe(0);
  });

  it('minimal bundle: no one-time keys → preKeyId 0, preKey/kyber undefined', () => {
    const b = apiBundleToPreKeyBundle({
      identityKeyPub: IDENTITY_B64,
      signedPreKey: { id: 7, pub: SPK_B64, sig: SPK_SIG_B64 },
    });
    expect(Array.from(b.identityKey)).toEqual([1, 2, 3, 4, 5]);
    expect(b.signedPreKeyId).toBe(7);
    expect(b.preKeyId).toBe(0);
    expect(b.preKey).toBeUndefined();
    expect(b.kyberPreKeyId).toBe(0);
    expect(b.kyberPreKey).toBeUndefined();
    expect(b.kyberPreKeySignature).toBeUndefined();
  });

  it('kyber fallback: pqLastResortPreKey is used when no one-time PQ key', () => {
    const b = apiBundleToPreKeyBundle({
      identityKeyPub: IDENTITY_B64,
      signedPreKey: { id: 3, pub: SPK_B64, sig: SPK_SIG_B64 },
      pqLastResortPreKey: { id: 55, pub: KYBER_B64, sig: KYBER_SIG_B64 },
    });
    expect(b.kyberPreKeyId).toBe(55);
    expect(Array.from(b.kyberPreKey!)).toEqual([16, 18, 17, 10]);
    expect(Array.from(b.kyberPreKeySignature!)).toEqual([19, 11, 20]);
    // one-time PQ key wins over the last-resort key when both exist.
    const withBoth = apiBundleToPreKeyBundle({
      identityKeyPub: IDENTITY_B64,
      signedPreKey: { id: 3, pub: SPK_B64, sig: SPK_SIG_B64 },
      oneTimePqPreKey: { id: 91, pub: OTP_B64, sig: KYBER_SIG_B64 },
      pqLastResortPreKey: { id: 55, pub: KYBER_B64, sig: KYBER_SIG_B64 },
    });
    expect(withBoth.kyberPreKeyId).toBe(91);
    expect(Array.from(withBoth.kyberPreKey!)).toEqual([13, 14, 15]);
  });

  it('each output buffer is a fresh copy (no shared references)', () => {
    const api = fullBundle();
    const a = apiBundleToPreKeyBundle(api);
    const b = apiBundleToPreKeyBundle(api);
    expect(a.identityKey).not.toBe(b.identityKey);
    expect(a.signedPreKey).not.toBe(b.signedPreKey);
    a.identityKey[0] = 255;
    expect(b.identityKey[0]).toBe(1);
    expect(api.identityKeyPub).toBe(IDENTITY_B64); // input untouched
  });
});

describe('base64ToUint8Array (converter-local helper)', () => {
  it('decodes exact byte vectors', () => {
    expect(Array.from(base64ToUint8Array('AQID'))).toEqual([1, 2, 3]);
    expect(Array.from(base64ToUint8Array(''))).toEqual([]);
    expect(Array.from(base64ToUint8Array('/w=='))).toEqual([255]);
    expect(Array.from(base64ToUint8Array('EBIRCg=='))).toEqual([16, 18, 17, 10]);
  });

  it('produces Uint8Array instances', () => {
    expect(base64ToUint8Array('AQID')).toBeInstanceOf(Uint8Array);
  });
});
