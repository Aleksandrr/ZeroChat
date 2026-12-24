import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  checkLock,
  delayForAttemptCount,
  recordFailure,
  recordSuccess,
  resetLoginGuardForTests,
} from '../login-guard.js';

afterEach(() => {
  resetLoginGuardForTests();
  vi.useRealTimers();
});

describe('login-guard (audit rec. P2)', () => {
  it('unlocked by default', () => {
    expect(checkLock('alice')).toEqual({ locked: false, retryAfterMs: 0 });
  });

  it('progressive delay grows quadratically and caps at 5s', () => {
    expect(delayForAttemptCount(1)).toBe(250);
    expect(delayForAttemptCount(2)).toBe(1000);
    expect(delayForAttemptCount(3)).toBe(2250);
    expect(delayForAttemptCount(5)).toBe(5000); // capped
    expect(delayForAttemptCount(50)).toBe(5000); // still capped
  });

  it('locks after 5 consecutive failures for the lockout window', () => {
    for (let i = 0; i < 5; i++) {
      recordFailure('brute');
    }
    const status = checkLock('brute');
    expect(status.locked).toBe(true);
    // 15-minute lockout window (config.security.lockoutDuration)
    expect(status.retryAfterMs).toBeGreaterThan(14 * 60 * 1000);
    expect(status.retryAfterMs).toBeLessThanOrEqual(15 * 60 * 1000);
  });

  it('FAILURE DURING AN ACTIVE LOCK DOES NOT LIFT IT (mutation iter #67)', () => {
    for (let i = 0; i < 5; i++) {
      recordFailure('racer');
    }
    expect(checkLock('racer').locked).toBe(true);
    // A failure racing past checkLock must keep the account locked —
    // the old code reset the counter and silently un-locked it.
    recordFailure('racer');
    const after = checkLock('racer');
    expect(after.locked).toBe(true);
    expect(after.retryAfterMs).toBeGreaterThan(14 * 60 * 1000);
  });

  it('a mid-lock failure PRESERVES the remaining window (no full re-lock)', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    for (let i = 0; i < 5; i++) {
      recordFailure('midlock'); // locked until 00:15
    }
    // Failure 1 minute into the lock: the preserved window has ~14 min
    // left. A full re-lock (the mutant) would report ~15 min again.
    vi.setSystemTime(new Date('2026-01-01T00:01:00Z'));
    recordFailure('midlock');
    const after = checkLock('midlock');
    expect(after.locked).toBe(true);
    expect(after.retryAfterMs).toBeLessThanOrEqual(14 * 60 * 1000);
  });

  it('a failure EXACTLY at lock expiry re-locks for a fresh window (boundary)', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    for (let i = 0; i < 5; i++) {
      recordFailure('boundary'); // locked until exactly 00:15:00.000
    }
    // At the exact expiry instant the lock is already lifted (remaining=0),
    // so this failure CONTINUES the counter (6) and re-locks — it must
    // not be treated as "still locked" (which would leave the account
    // unlocked one tick later).
    vi.setSystemTime(new Date('2026-01-01T00:15:00Z'));
    recordFailure('boundary');
    const after = checkLock('boundary');
    expect(after.locked).toBe(true);
    expect(after.retryAfterMs).toBeGreaterThan(14 * 60 * 1000);
  });

  it('the lock lifts exactly when it expires (boundary, fake clock)', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    for (let i = 0; i < 5; i++) {
      recordFailure('clocked');
    }
    expect(checkLock('clocked').locked).toBe(true);
    // 15 minutes later to the millisecond: remaining === 0 → unlocked
    vi.setSystemTime(new Date('2026-01-01T00:15:00Z'));
    expect(checkLock('clocked')).toEqual({ locked: false, retryAfterMs: 0 });
    // One ms BEFORE expiry it is still locked
    vi.setSystemTime(new Date('2026-01-01T00:14:59.999Z'));
    expect(checkLock('clocked').locked).toBe(true);
  });

  it('failures after an EXPIRED lock continue the counter (no clean slate)', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    for (let i = 0; i < 5; i++) {
      recordFailure('phoenix');
    }
    // Lock expires; the very next failure re-locks immediately (count 6 ≥ 5)
    vi.setSystemTime(new Date('2026-01-01T00:16:00Z'));
    recordFailure('phoenix');
    expect(checkLock('phoenix').locked).toBe(true);
  });

  it('is case- and space-insensitive (same account)', () => {
    recordFailure('Alice');
    recordFailure(' alice ');
    recordFailure('ALICE');
    expect(checkLock('alice').locked).toBe(false);
    recordFailure('aLiCe'); // 4th
    recordFailure('alice'); // 5th → locked
    expect(checkLock('ALICE').locked).toBe(true);
  });

  it('a success resets the counter', () => {
    recordFailure('bob');
    recordFailure('bob');
    recordFailure('bob');
    recordSuccess('bob');
    recordFailure('bob'); // counter restarted at 1
    expect(checkLock('bob').locked).toBe(false);
    // And the restart is observable through the progressive delay
    expect(recordFailure('bob')).toBe(1000); // count 2 after the restart
  });

  it('resetLoginGuardForTests wipes ALL state', () => {
    for (let i = 0; i < 5; i++) {
      recordFailure('wiped');
    }
    expect(checkLock('wiped').locked).toBe(true);
    resetLoginGuardForTests();
    expect(checkLock('wiped')).toEqual({ locked: false, retryAfterMs: 0 });
    // Counter starts from scratch
    expect(recordFailure('wiped')).toBe(250);
  });

  it('ghost usernames lock identically to real ones (no enumeration oracle)', () => {
    for (let i = 0; i < 5; i++) {
      recordFailure('ghost_user_404');
    }
    expect(checkLock('ghost_user_404').locked).toBe(true);
  });

  it('failures on one account do not affect another', () => {
    for (let i = 0; i < 5; i++) {
      recordFailure('victim');
    }
    expect(checkLock('other')).toEqual({ locked: false, retryAfterMs: 0 });
  });

  it('recordFailure returns the delay to sleep', () => {
    expect(recordFailure('d1')).toBe(250);
    expect(recordFailure('d1')).toBe(1000);
  });
});

describe('login-guard stale-entry GC (memory hygiene)', () => {
  it('does NOT gc at exactly 10 000 tracked usernames (boundary)', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    recordFailure('aged-user');
    // Age the entry far past STALE_MS (24h)…
    vi.setSystemTime(new Date('2026-01-02T01:00:00Z'));
    // …but keep the map at exactly 10 000 entries: gc must NOT run,
    // so the failure counter continues (2nd attempt → 1000ms delay).
    for (let i = 0; i < 9_999; i++) {
      recordFailure(`filler-${i}`);
    }
    expect(recordFailure('aged-user')).toBe(1000);
  });

  it('gcs stale entries once the map exceeds 10 000 usernames', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    recordFailure('aged-user');
    vi.setSystemTime(new Date('2026-01-02T01:00:00Z'));
    for (let i = 0; i < 10_000; i++) {
      recordFailure(`filler-${i}`);
    }
    // Map > 10 000 → gc ran → the 25h-old entry is gone → counter restarts
    expect(recordFailure('aged-user')).toBe(250);
  });

  it('unlocked entries are cheap gc fodder (lockedUntil=0 reads as epoch — documented behavior)', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    recordFailure('unlocked-user'); // count 1, lockedUntil = 0 (epoch!)
    vi.setSystemTime(new Date('2026-01-01T00:01:00Z')); // only 1 minute later
    for (let i = 0; i < 10_000; i++) {
      recordFailure(`filler-${i}`);
    }
    // `now - (0 + LOCKOUT_MS)` is ~56 years, so an UNLOCKED entry is
    // always gc-eligible the moment the map exceeds 10 000 usernames.
    // Losing an unlocked entry only resets a progressive delay — the
    // cost is negligible and the map stays bounded. Pinned as-is.
    expect(recordFailure('unlocked-user')).toBe(250);
  });

  it('a lock that expired 90 minutes ago is NOT stale (stale threshold is 24h, not 30min)', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    for (let i = 0; i < 5; i++) {
      recordFailure('expired-lock'); // locked until 00:15, count 5
    }
    // At 02:00 the lock expired 1h45m ago; now - (expiry + LOCKOUT) = 90min,
    // far below the 24h staleness threshold → the entry must survive gc.
    vi.setSystemTime(new Date('2026-01-01T02:00:00Z'));
    for (let i = 0; i < 10_000; i++) {
      recordFailure(`filler-${i}`);
    }
    // Counter continues from 5 → count 6 → delay capped at 5000ms
    expect(recordFailure('expired-lock')).toBe(5000);
  });

  it('a lock whose (expiry + LOCKOUT) is EXACTLY 24h old is NOT stale yet (strict >)', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    for (let i = 0; i < 5; i++) {
      recordFailure('exact24'); // locked until 00:15
    }
    // At 00:15 + 24h: now - (expiry + 15min) = exactly 24h → NOT stale
    // (strict >). A mutant with >= or a shifted reference point deletes
    // the entry and restarts the counter at 250ms.
    vi.setSystemTime(new Date('2026-01-02T00:15:00Z'));
    for (let i = 0; i < 10_000; i++) {
      recordFailure(`filler-${i}`);
    }
    expect(recordFailure('exact24')).toBe(5000); // count continues → 6
  });
});
