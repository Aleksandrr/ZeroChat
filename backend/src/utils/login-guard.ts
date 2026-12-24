/**
 * Per-account login throttling (security-audit recommendation P2).
 *
 * PROBLEM (report §7, priority 2): rate limits were IP-only. A shared NAT
 * pool punishes honest users, while a distributed attacker rotating IPs
 * gets a free run at a single account.
 *
 * MITIGATION: per-USERNAME tracking with two layers, applied uniformly to
 * existing and non-existing accounts (no enumeration oracle — the timing
 * equalization from Task 16 F-2 is preserved, both paths run argon2 and
 * both accrue identical lock state):
 *
 *   1. Progressive delay — each consecutive failure adds a quadratic
 *      server-side async sleep before the response (250ms, 1s, 2.25s …
 *      capped at 5s). `await`-based, never blocks the event loop.
 *   2. Temporary lockout — after `maxLoginAttempts` (5) consecutive
 *      failures the account rejects logins for `lockoutDuration` (15 min)
 *      with 429, regardless of source IP.
 *
 * A successful login resets the counter. State is in-memory (single
 * backend instance in the docker stack — documented residual limitation:
 * a multi-instance deployment must move these counters to Redis).
 */

import { config } from '../config/index.js';

interface AttemptState {
  count: number;
  lockedUntil: number;
}

const MAX_ATTEMPTS = config.security.maxLoginAttempts;
const LOCKOUT_MS = config.security.lockoutDuration;
const BASE_DELAY_MS = 250;
const MAX_DELAY_MS = 5000;

// username (lowercased) → attempt state
const attempts = new Map<string, AttemptState>();

// Opportunistic cleanup so the map cannot grow unbounded from
// never-again-seen usernames (triggered from recordFailure).
const STALE_MS = Math.max(LOCKOUT_MS * 2, 24 * 60 * 60 * 1000);

function keyOf(username: string): string {
  return username.trim().toLowerCase();
}

function gc(): void {
  const now = Date.now();
  for (const [key, state] of attempts) {
    if (state.lockedUntil < now && now - (state.lockedUntil + LOCKOUT_MS) > STALE_MS) {
      attempts.delete(key);
    }
  }
}

export interface LockStatus {
  locked: boolean;
  /** Milliseconds until the lock lifts (0 when unlocked). */
  retryAfterMs: number;
}

/** Current lock state for a username. */
export function checkLock(username: string): LockStatus {
  const state = attempts.get(keyOf(username));
  if (!state) return { locked: false, retryAfterMs: 0 };

  const remaining = state.lockedUntil - Date.now();
  if (remaining > 0) {
    return { locked: true, retryAfterMs: remaining };
  }
  return { locked: false, retryAfterMs: 0 };
}

/** Delay imposed by the Nth consecutive failure (exposed for tests). */
export function delayForAttemptCount(count: number): number {
  const raw = BASE_DELAY_MS * count * count;
  return Math.min(raw, MAX_DELAY_MS);
}

/**
 * Record a failed attempt. Returns the delay the caller should sleep
 * before answering (progressive layer).
 */
export function recordFailure(username: string): number {
  const key = keyOf(username);
  const now = Date.now();

  if (attempts.size > 10_000) gc();

  const state = attempts.get(key);

  // SECURITY (mutation iter #67): a failure arriving DURING an active lock
  // must not lift the lock. The previous form —
  //   `state && state.lockedUntil < now ? state.count + 1 : 1`
  // — reset the counter to 1 for a still-locked account, which also zeroed
  // lockedUntil: a request racing past checkLock could brute-force through
  // the lockout window. Fail-closed: keep the existing state untouched.
  if (state && state.lockedUntil > now) {
    return delayForAttemptCount(state.count);
  }

  const count = state ? state.count + 1 : 1;

  const next: AttemptState = {
    count,
    lockedUntil: count >= MAX_ATTEMPTS ? now + LOCKOUT_MS : 0,
  };
  attempts.set(key, next);

  return delayForAttemptCount(count);
}

/** Reset the counter after a successful login. */
export function recordSuccess(username: string): void {
  attempts.delete(keyOf(username));
}

/** Sleep helper (async, event-loop friendly). */
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Test-only: wipe state between test cases. */
export function resetLoginGuardForTests(): void {
  attempts.clear();
}
