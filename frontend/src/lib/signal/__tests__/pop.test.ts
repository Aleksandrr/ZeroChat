/**
 * Unit tests for the Identity PoP challenge builder (lib/signal/pop.ts).
 *
 * The challenge is a wire contract: it MUST stay byte-identical to the
 * backend's buildPopChallenge (backend/src/services/identity-pop.ts).
 * These tests pin the exact canonical string so an accidental format
 * change on either side breaks a test, not production registration.
 *
 * signPopChallenge itself needs an initialized WASM runtime (identity key
 * pair) and is exercised end-to-end by the backend integration suite
 * (keys-devices.integration.test.ts) together with the wasm signer.
 */

import { describe, expect, it } from 'vitest';

import {
  buildPopChallengeBytes,
  POP_CHALLENGE_VERSION,
} from '../pop';

function decode(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}

describe('buildPopChallengeBytes (canonical PoP wire contract)', () => {
  it('builds the documented pipe-joined form', () => {
    const bytes = buildPopChallengeBytes('user-1', 7, 'IDENT_PUB', 'SPK_PUB');
    expect(decode(bytes)).toBe('zc-pop-v1|user-1|7|IDENT_PUB|SPK_PUB');
  });

  it('renders a null deviceId as an empty field', () => {
    const bytes = buildPopChallengeBytes('user-1', null, 'IDENT_PUB', 'SPK_PUB');
    expect(decode(bytes)).toBe('zc-pop-v1|user-1||IDENT_PUB|SPK_PUB');
  });

  it('renders an undefined deviceId as an empty field', () => {
    const bytes = buildPopChallengeBytes('user-1', undefined, 'IDENT_PUB', 'SPK_PUB');
    expect(decode(bytes)).toBe('zc-pop-v1|user-1||IDENT_PUB|SPK_PUB');
  });

  it('stringifies a numeric deviceId without decoration', () => {
    const bytes = buildPopChallengeBytes('u', 127, 'A', 'B');
    expect(decode(bytes)).toBe('zc-pop-v1|u|127|A|B');
  });

  it('passes string deviceIds through unchanged', () => {
    const bytes = buildPopChallengeBytes('u', 'dev_abc', 'A', 'B');
    expect(decode(bytes)).toBe('zc-pop-v1|u|dev_abc|A|B');
  });

  it('is UTF-8 encoded (non-ASCII ids survive byte-for-byte)', () => {
    const bytes = buildPopChallengeBytes('юзер', 1, 'ключ', 'spk');
    expect(decode(bytes)).toBe('zc-pop-v1|юзер|1|ключ|spk');
    // Byte length must exceed the UTF-16 code-unit length: Cyrillic chars
    // take 2 bytes in UTF-8.
    expect(bytes.length).toBeGreaterThan('zc-pop-v1|юзер|1|ключ|spk'.length);
  });

  it('the canonical form always has exactly 5 pipe-separated fields', () => {
    // Standard base64 (A–Z a–z 0–9 + / =) never contains '|' — the format
    // relies on that invariant. This test documents it.
    const bytes = buildPopChallengeBytes('u', 1, 'AAA', 'BBB');
    expect(decode(bytes).split('|')).toHaveLength(5);
  });

  it('exposes the version tag used by the backend', () => {
    expect(POP_CHALLENGE_VERSION).toBe('zc-pop-v1');
  });
});
