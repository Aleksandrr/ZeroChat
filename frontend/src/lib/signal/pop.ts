/**
 * Identity Proof-of-Possession (PoP) — client side.
 *
 * The backend (services/identity-pop.ts, directive 2026-12-23) refuses to
 * store a key bundle unless the publisher proves possession of the identity
 * PRIVATE key. Proof = XEdDSA signature (signWithIdentityKey, the libsignal
 * primitive from @getmaapp/signal-wasm) over a canonical, deterministic
 * challenge:
 *
 *   zc-pop-v1|<userId>|<deviceId-or-empty>|<identityKeyPubBase64>|<signedPreKeyPubBase64>
 *
 * The challenge is byte-identical on both sides (UTF-8 of the pipe-joined
 * string); every field is the literal value sent in the publish payload.
 * Deterministic => no nonce round-trip; stateless replay-safety comes from
 * the fact that the signature binds the very key material it authorizes.
 */

import { requireIdentityKeyPair, wasmModule } from './signal-runtime';

/** Domain-separated PoP challenge version tag (mirrors backend). */
export const POP_CHALLENGE_VERSION = 'zc-pop-v1';

/**
 * Build the canonical PoP challenge bytes. MUST stay byte-identical to
 * backend's buildPopChallenge in services/identity-pop.ts.
 */
export function buildPopChallengeBytes(
  userId: string,
  deviceId: number | string | null | undefined,
  identityKeyPubBase64: string,
  signedPreKeyPubBase64: string,
): Uint8Array {
  const canonical = [
    POP_CHALLENGE_VERSION,
    userId,
    deviceId === null || deviceId === undefined ? '' : String(deviceId),
    identityKeyPubBase64,
    signedPreKeyPubBase64,
  ].join('|');
  return new TextEncoder().encode(canonical);
}

/**
 * Sign the canonical PoP challenge with the local identity private key.
 * Returns a base64 signature to attach to the publish payload as
 * `popSignature`.
 *
 * Throws when the Signal runtime is not initialized (no identity key pair)
 * — callers treat that as "cannot publish" and surface the error.
 */
export function signPopChallenge(
  userId: string,
  deviceId: number | string | null | undefined,
  identityKeyPubBase64: string,
  signedPreKeyPubBase64: string,
): string {
  const ikp = requireIdentityKeyPair();
  const W = wasmModule;
  if (!W) {
    throw new Error('PoP: signal-wasm not initialized');
  }
  const challenge = buildPopChallengeBytes(userId, deviceId, identityKeyPubBase64, signedPreKeyPubBase64);
  const signature = W.signWithIdentityKey(ikp.private_key, challenge);
  // Base64 (standard alphabet) — the same encoding every other key field
  // uses on the wire.
  let bin = '';
  for (const b of signature) bin += String.fromCharCode(b);
  return btoa(bin);
}
