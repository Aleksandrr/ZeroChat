/**
 * Shared helpers for the /keys route family: rate-limit presets and
 * public-key shape validators.
 * Extracted from routes/keys.ts (RULES.md §1.11).
 */
import { FastifyRequest } from 'fastify';
import { decodeBase64 } from '../services/crypto-utils.js';

// Rate limits
// KEY_*_RATE_LIMIT_MAX exists so the test suites (which fan out many
// publish/one-time calls per file) can raise the ceiling the same way
// they already raise RATE_LIMIT_MAX — production keeps the defaults.
export const keysPublishRateLimit = {
  timeWindow: '1 minute',
  max: Number(process.env['KEYS_PUBLISH_RATE_LIMIT_MAX'] ?? 10),
};

/**
 * SECURITY: bundle fetch is the most expensive PQXDH operation (it
 * consumes a one-time prekey atomically) and a common target for
 * enumeration / DoS. We cap at 20/min per (requester, target) pair
 * — a legitimate user fetching one bundle per recipient will never
 * hit this, but an attacker trying to drain someone's prekey pool
 * will be throttled quickly.
 */
export const keysBundleRateLimit = {
  timeWindow: '1 minute',
  max: 20,
  keyGenerator: (req: FastifyRequest) => `${req.user?.userId ?? req.ip}:${(req.params as { userId?: string }).userId ?? ''}`,
};

// Master HMAC secret for deriving user-specific secrets.
// @removed — HMAC requirement was removed from /publish and /one-time
// endpoints (see inline comment in the `/publish` handler for full rationale).
// The `HMAC_SECRET` env var is not required anywhere either (removed from
// `checkProductionSecrets()` and the deploy templates in iter #68): the
// client-side signing flow it served is gone and no code consumes it.

/**
 * Validates HMAC signature and timestamp for replay attack protection.
 *
 * @removed HMAC requirement was removed from /publish and /one-time endpoints
 * because the master secret was bundled into the frontend (VITE_HMAC_SECRET)
 * and trivially recoverable. JWT auth + identity key immutability + deviceId
 * ownership check provide equivalent protection without a client-side secret.
 * See the inline comment in the `/publish` handler for full rationale.
 */

/**
 * Проверяет что ключ является именно публичным (не приватным)
 * X25519 публичный ключ - 33 байта (0x05 префикс + 32 байта данных)
 */
export function isPublicKey(pubKey: string): boolean {
  try {
    const decoded = decodeBase64(pubKey);
    // X25519 публичный ключ = 33 байта (0x05 DJB-префикс + 32 байта данных).
    // Префикс обязателен (mutation iter #67): libsignal всегда сериализует
    // X25519-ключи с 0x05, буфер 33 байта без префикса — не ключ, а мусор,
    // прошедший проверку длины.
    return decoded.length === 33 && decoded[0] === 0x05;
  } catch {
    return false;
  }
}

/**
 * Проверяет PQ (Kyber) публичный ключ. Kyber public keys are much
 * larger than X25519 keys (1184 bytes for Kyber-768, 1568 for Kyber-1024),
 * so the X25519-specific 33-byte check in `isPublicKey` would reject them.
 * We accept any non-empty base64-decodable buffer in the [800, 4096] byte
 * range as a defensive sanity check.
 */
export function isPqPublicKey(pubKey: string): boolean {
  try {
    const decoded = decodeBase64(pubKey);
    return decoded.length >= 800 && decoded.length <= 4096;
  } catch {
    return false;
  }
}
