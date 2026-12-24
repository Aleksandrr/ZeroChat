/**
 * Live-path TOFU identity watching (iter #68).
 *
 * The TOFU state machine itself lives in `safety-number.ts`
 * (first-sight recording, change detection, manual verification).
 * This module adds the two live-flow hooks that were missing before
 * #68 — previously a sighting was only recorded when the user opened
 * Settings → «Безопасность», so an identity change went unnoticed in
 * the actual chat flow:
 *
 *  1. INITIATOR side — wired inside `signal-crypto.processPreKeyBundle`
 *     (the single choke point every session establishment funnels
 *     through: chats, on-demand recovery, calls, sync). The peer's
 *     identity pubkey is already in hand there — no extra fetch.
 *  2. RESPONDER side — `evaluateIncomingIdentity` below, called after
 *     a PreKeyMessage (messageType 3) decrypts successfully, i.e. a
 *     NEW session with the sender was just created. The sender's
 *     current identity key is fetched and compared against the
 *     first-seen one; a mismatch surfaces to the user exactly once
 *     per tab session (toast dedupe).
 *
 * Pure logic + injected fetcher — unit-testable and mutation-friendly
 * (no WASM, no network, no React).
 */

import { recordIdentitySighting } from './safety-number';

/** Injected way to fetch a user's current identity pubkey (base64). */
export type IdentityKeyFetcher = (userId: string) => Promise<string | null>;

/** Users already warned about in this tab session (toast dedupe). */
const warnedInSession = new Set<string>();

/** Forget the per-session dedupe state (test hook). */
export function resetTofuWatch(): void {
  warnedInSession.clear();
}

/** Has this user already produced a warning in the current session? */
export function isTofuWarned(userId: string): boolean {
  return warnedInSession.has(userId);
}

/**
 * Responder-side TOFU check after a successful PreKeyMessage decrypt.
 *
 * Fetches the sender's CURRENT server-side identity key and records a
 * sighting (first sight → 'unverified', mismatch → 'changed'; the stored
 * key is never auto-overwritten — see safety-number.ts).
 *
 * Returns `'changed'` exactly ONCE per user per tab session so the
 * caller can show a security toast without spamming on every new
 * device/session; `null` in every other case:
 *  - fetch failed (network) — silent, non-blocking;
 *  - server has no key for the user;
 *  - status is 'verified' / 'unverified' (nothing to warn about);
 *  - status is 'changed' but the user was already warned this session.
 */
export async function evaluateIncomingIdentity(
  senderId: string,
  fetchIdentityKey: IdentityKeyFetcher,
): Promise<'changed' | null> {
  // Network/server hiccup resolves to null — a TOFU warning must not
  // spam on flakes, and a failed check must never block delivery.
  const key = await fetchIdentityKey(senderId).catch(() => null);
  if (!key) return null;

  const status = recordIdentitySighting(senderId, key);
  if (status !== 'changed') return null;
  if (warnedInSession.has(senderId)) return null;

  warnedInSession.add(senderId);
  return 'changed';
}

/**
 * Fire-and-forget wrapper for the incoming-message pipeline.
 *
 * Owns ALL the eligibility branching so the (complexity-ratcheted)
 * message pipeline stays branch-free: only PreKeyMessages (type 3 —
 * a NEW session was just created), never self-delivery, never absent
 * user context. The warning callback fires at most once per user per
 * tab session (dedupe inside `evaluateIncomingIdentity`).
 */
export function watchIncomingIdentity(
  messageType: number,
  senderId: string | undefined,
  currentUserId: string | undefined,
  fetchIdentityKey: IdentityKeyFetcher,
  onWarning: () => void,
): void {
  if (messageType !== 3) return;
  if (!senderId || !currentUserId || senderId === currentUserId) return;

  void (async () => {
    const changed = await evaluateIncomingIdentity(senderId, fetchIdentityKey);
    if (changed) onWarning();
  })();
}
