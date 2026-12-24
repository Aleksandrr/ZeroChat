/**
 * Crypto Utilities - Utility functions for cryptographic operations
 *
 * History (mutation iteration #67, plan 007 «mutator»): this module used to
 * carry an HMAC request-signing family (createHmac/verifyHmac + secret
 * resolution) and a set of key-shape validators (isValidPublicKey,
 * detectKeyType, isEd25519Key, isX25519Key, isEcdsaP256Key, encodeBase64).
 * The HMAC flow was removed from /keys endpoints years of builds ago
 * (see keys-helpers.ts: the master secret was bundled into the frontend
 * and trivially recoverable), and the validators were superseded by the
 * stricter isPublicKey/isPqPublicKey in routes/keys-helpers.ts. A usage
 * audit during the mutation deep-check found ZERO non-test importers for
 * all of them, so they were removed rather than mutation-tested
 * («Subtract Before You Add», §2.5).
 *
 * What survives is the one function with live callers.
 */
/**
 * Декодирует Base64 строку в Buffer
 */
export function decodeBase64(base64: string): Buffer {
  return Buffer.from(base64, 'base64');
}
