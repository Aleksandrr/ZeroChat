/**
 * Live-path TOFU watching (iter #68) — unit contract.
 *
 * Covers the responder-side hook: after a PreKeyMessage decrypts,
 * the sender's CURRENT server-side identity key is compared against
 * the first-seen one. A mismatch must surface exactly ONCE per user
 * per tab session (toast dedupe), never auto-overwrite the stored
 * key, and never throw on fetch failures.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  acceptChangedIdentity,
  peekIdentityStatus,
  recordIdentitySighting,
} from '../signal/safety-number';
import {
  evaluateIncomingIdentity,
  isTofuWarned,
  resetTofuWatch,
  watchIncomingIdentity,
} from '../signal/tofu-watch';

const USER = 'tofu-user-1';
const KEY_V1 = 'aWRlbnRpdHkta2V5LXZlcnNpb24tMQ==';
const KEY_V2 = 'aWRlbnRpdHkta2V5LXZlcnNpb24tMg==';

/** Fetcher stub: serves the "current server key" for the user. */
function serverKey(key: string | null): (userId: string) => Promise<string | null> {
  return (userId) => {
    expect(userId).toBe(USER); // guard against cross-user leakage in stubs
    return Promise.resolve(key);
  };
}

describe('evaluateIncomingIdentity (responder-side TOFU)', () => {
  beforeEach(() => {
    localStorage.clear();
    resetTofuWatch();
  });

  afterEach(() => {
    localStorage.clear();
    resetTofuWatch();
  });

  it('first sighting records the key and returns null (no warning)', async () => {
    await expect(evaluateIncomingIdentity(USER, serverKey(KEY_V1))).resolves.toBeNull();
    // The key is now stored — the TOFU baseline exists.
    expect(peekIdentityStatus(USER, KEY_V1)).toBe('unverified');
    expect(isTofuWarned(USER)).toBe(false);
  });

  it('same key again → null (stable identity is not a warning)', async () => {
    await evaluateIncomingIdentity(USER, serverKey(KEY_V1));
    await expect(evaluateIncomingIdentity(USER, serverKey(KEY_V1))).resolves.toBeNull();
    expect(isTofuWarned(USER)).toBe(false);
  });

  it('changed key → "changed" exactly ONCE per user per session', async () => {
    await evaluateIncomingIdentity(USER, serverKey(KEY_V1));

    await expect(evaluateIncomingIdentity(USER, serverKey(KEY_V2))).resolves.toBe('changed');
    expect(isTofuWarned(USER)).toBe(true);

    // Second new-session message from the same user: still changed on
    // the wire, but the toast must not spam — dedupe returns null.
    await expect(evaluateIncomingIdentity(USER, serverKey(KEY_V2))).resolves.toBeNull();
    // ...and the stored key was NOT silently overwritten.
    expect(peekIdentityStatus(USER, KEY_V1)).toBe('unverified');
    expect(peekIdentityStatus(USER, KEY_V2)).toBe('changed');
  });

  it('after the user accepts the new key, a later check is quiet again', async () => {
    await evaluateIncomingIdentity(USER, serverKey(KEY_V1));
    await evaluateIncomingIdentity(USER, serverKey(KEY_V2)); // warns
    acceptChangedIdentity(USER, KEY_V2); // explicit re-verification

    await expect(evaluateIncomingIdentity(USER, serverKey(KEY_V2))).resolves.toBeNull();
  });

  it('null key (user has no published devices) → null, nothing recorded', async () => {
    await expect(evaluateIncomingIdentity(USER, serverKey(null))).resolves.toBeNull();
    // Nothing was recorded: a DIFFERENT key still looks unseen (not 'changed').
    expect(peekIdentityStatus(USER, KEY_V2)).toBe('unverified');
  });

  it('fetcher rejection is swallowed → null (never blocks delivery)', async () => {
    const failing = vi.fn(() => Promise.reject(new Error('network down')));
    await expect(evaluateIncomingIdentity(USER, failing)).resolves.toBeNull();
    expect(failing).toHaveBeenCalledTimes(1);
    expect(isTofuWarned(USER)).toBe(false);
  });

  it('warning state is per-user: another user changing keys still warns', async () => {
    const other = 'tofu-user-2';
    await evaluateIncomingIdentity(USER, serverKey(KEY_V1));
    // user-1 already changed once (warned):
    await evaluateIncomingIdentity(USER, serverKey(KEY_V2));

    // user-2 first sight then change — independent dedupe bucket.
    await evaluateIncomingIdentity(other, async (id) => (id === other ? KEY_V1 : null));
    await expect(
      evaluateIncomingIdentity(other, async (id) => (id === other ? KEY_V2 : null)),
    ).resolves.toBe('changed');
    expect(isTofuWarned(other)).toBe(true);
  });

  it('resetTofuWatch clears the dedupe: the same change warns again', async () => {
    recordIdentitySighting(USER, KEY_V1); // baseline exists
    await expect(evaluateIncomingIdentity(USER, serverKey(KEY_V2))).resolves.toBe('changed');
    resetTofuWatch();
    await expect(evaluateIncomingIdentity(USER, serverKey(KEY_V2))).resolves.toBe('changed');
  });
});

describe('watchIncomingIdentity (pipeline wrapper: eligibility + fire-and-forget)', () => {
  beforeEach(() => {
    localStorage.clear();
    resetTofuWatch();
  });

  afterEach(() => {
    localStorage.clear();
    resetTofuWatch();
  });

  function flush(): Promise<void> {
    // One macrotask turn is enough for the wrapper's async IIFE to settle
    // (the stubbed fetcher resolves immediately).
    return new Promise((resolve) => setTimeout(resolve, 0));
  }

  it('non-PreKeyMessage (type 2) never fetches and never warns', async () => {
    const fetcher = vi.fn(async () => KEY_V1);
    const onWarning = vi.fn();
    watchIncomingIdentity(2, USER, 'me', fetcher, onWarning);
    await flush();
    expect(fetcher).not.toHaveBeenCalled();
    expect(onWarning).not.toHaveBeenCalled();
  });

  it('self-delivery (sender === current user) is skipped', async () => {
    const fetcher = vi.fn(async () => KEY_V1);
    const onWarning = vi.fn();
    watchIncomingIdentity(3, 'me', 'me', fetcher, onWarning);
    await flush();
    expect(fetcher).not.toHaveBeenCalled();
    expect(onWarning).not.toHaveBeenCalled();
  });

  it('missing sender/user context is skipped (no throw)', async () => {
    const fetcher = vi.fn(async () => KEY_V1);
    const onWarning = vi.fn();
    expect(() => watchIncomingIdentity(3, undefined, 'me', fetcher, onWarning)).not.toThrow();
    expect(() => watchIncomingIdentity(3, USER, undefined, fetcher, onWarning)).not.toThrow();
    await flush();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('type-3 from a peer with a changed key fires the warning exactly once', async () => {
    recordIdentitySighting(USER, KEY_V1); // baseline
    const onWarning = vi.fn();
    watchIncomingIdentity(3, USER, 'me', serverKey(KEY_V2), onWarning);
    await flush();
    expect(onWarning).toHaveBeenCalledTimes(1);

    // A second new-session message: deduped, no second warning.
    watchIncomingIdentity(3, USER, 'me', serverKey(KEY_V2), onWarning);
    await flush();
    expect(onWarning).toHaveBeenCalledTimes(1);
  });

  it('type-3 with a stable key: no warning, sighting recorded', async () => {
    recordIdentitySighting(USER, KEY_V1);
    const onWarning = vi.fn();
    watchIncomingIdentity(3, USER, 'me', serverKey(KEY_V1), onWarning);
    await flush();
    expect(onWarning).not.toHaveBeenCalled();
    expect(isTofuWarned(USER)).toBe(false);
  });
});
