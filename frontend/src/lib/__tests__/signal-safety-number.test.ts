/**
 * Safety number formatting + TOFU identity trust (lib/signal/safety-number.ts).
 *
 * Zero-coverage gap found by mutation iteration #67 (plan 007 «mutator»):
 * 115 mutants in this module had NO fast tests at all — the module is
 * pure string math + localStorage, so the full surface is pinned here.
 * The TOFU state machine is security-critical: a regression here either
 * silently trusts changed identity keys (MITM blindness) or permanently
 * bricks a contact ('changed' loop).
 */
import { beforeEach, describe, expect, it } from 'vitest';

import {
  acceptChangedIdentity,
  forgetKnownIdentity,
  formatSafetyNumberFull,
  formatSafetyNumberShort,
  markContactVerified,
  peekIdentityStatus,
  recordIdentitySighting,
  safetyNumbersMatch,
  safetyNumberToQrPayload,
  unmarkContactVerified,
} from '@/lib/signal/safety-number';

const D60 = '123456789012345678901234567890123456789012345678901234567890';

beforeEach(() => {
  localStorage.clear();
});

describe('formatSafetyNumberFull', () => {
  it('formats 60 digits into 12 groups of 5, space-separated', () => {
    expect(formatSafetyNumberFull(D60)).toBe(
      '12345 67890 12345 67890 12345 67890 12345 67890 12345 67890 12345 67890',
    );
  });

  it('strips non-digit characters before formatting', () => {
    const junked = D60.slice(0, 5) + ' ' + D60.slice(5, 10) + '-' + D60.slice(10);
    expect(formatSafetyNumberFull(junked)).toBe(formatSafetyNumberFull(D60));
  });

  it('truncates anything beyond 60 digits', () => {
    expect(formatSafetyNumberFull(D60 + '999')).toBe(formatSafetyNumberFull(D60));
  });

  it('pads short input with trailing zeros to the full 60', () => {
    const out = formatSafetyNumberFull('42');
    expect(out.startsWith('42000 00000')).toBe(true);
    expect(out).toHaveLength(60 + 11); // 60 digits + 11 group separators
  });
});

describe('formatSafetyNumberShort', () => {
  it('formats the first 12 digits into 3 groups of 4, dash-separated', () => {
    expect(formatSafetyNumberShort(D60)).toBe('1234-5678-9012');
  });

  it('pads input shorter than 12 digits', () => {
    expect(formatSafetyNumberShort('9')).toBe('9000-0000-0000');
  });

  it('ignores everything past digit 12 and non-digits', () => {
    expect(formatSafetyNumberShort('1a2b3c4d5e6f7g8h9i0j1k2l3')).toBe('1234-5678-9012');
  });
});

describe('safetyNumberToQrPayload', () => {
  it('wraps the bare digits into the URL-style payload', () => {
    expect(safetyNumberToQrPayload(D60)).toBe(`safety-number:${D60}`);
  });

  it('strips non-digits from the payload', () => {
    expect(safetyNumberToQrPayload('123 456-789')).toBe('safety-number:123456789');
  });
});

describe('safetyNumbersMatch (constant-time compare)', () => {
  it('accepts identical numbers regardless of formatting', () => {
    expect(safetyNumbersMatch(D60, formatSafetyNumberFull(D60))).toBe(true);
  });

  it('rejects a single differing digit', () => {
    const other = D60.slice(0, 30) + (D60[30] === '0' ? '1' : '0') + D60.slice(31);
    expect(safetyNumbersMatch(D60, other)).toBe(false);
  });

  it('rejects different lengths', () => {
    expect(safetyNumbersMatch(D60, D60.slice(0, 59))).toBe(false);
  });

  it('rejects different lengths with the SHORTER number first', () => {
    // The loop walks cleanA: without the length guard a short A that is a
    // prefix of B would compare equal on every visited position.
    expect(safetyNumbersMatch('12', '1234')).toBe(false);
    expect(safetyNumbersMatch(D60.slice(0, 59), D60)).toBe(false);
  });

  it('strips non-digits from BOTH arguments before comparing', () => {
    // Regression for a broken \D regex: junk inside the FIRST argument
    // must not leak into the comparison.
    expect(safetyNumbersMatch('123 456', '123456')).toBe(true);
    expect(safetyNumbersMatch('12-34-56', '123457')).toBe(false);
  });

  it('compares every position: a difference in the LAST digit is caught', () => {
    const other = D60.slice(0, 59) + (D60[59] === '0' ? '1' : '0');
    expect(safetyNumbersMatch(D60, other)).toBe(false);
  });
});

describe('TOFU identity state machine', () => {
  const USER = 'user-a';
  const KEY1 = 'a2V5LW9uZQ=='; // "key-one"
  const KEY2 = 'a2V5LXR3bw=='; // "key-two"

  it('first sighting records the key and reports unverified', () => {
    expect(recordIdentitySighting(USER, KEY1)).toBe('unverified');
    // The key was actually persisted
    expect(localStorage.getItem('zc:known-identities')).toContain(KEY1);
  });

  it('re-sighting the SAME key stays unverified until manually verified', () => {
    recordIdentitySighting(USER, KEY1);
    expect(recordIdentitySighting(USER, KEY1)).toBe('unverified');
  });

  it('after manual verification the same key reports verified', () => {
    recordIdentitySighting(USER, KEY1);
    markContactVerified(USER);
    expect(recordIdentitySighting(USER, KEY1)).toBe('verified');
    expect(peekIdentityStatus(USER, KEY1)).toBe('verified');
  });

  it('a DIFFERENT key reports changed and does NOT overwrite the stored key', () => {
    recordIdentitySighting(USER, KEY1);
    markContactVerified(USER);
    expect(recordIdentitySighting(USER, KEY2)).toBe('changed');
    // TOFU violation is never auto-resolved: the old key is still stored
    expect(localStorage.getItem('zc:known-identities')).toContain(KEY1);
    expect(localStorage.getItem('zc:known-identities')).not.toContain(KEY2);
    expect(peekIdentityStatus(USER, KEY1)).toBe('verified');
    expect(peekIdentityStatus(USER, KEY2)).toBe('changed');
  });

  it('unmarkContactVerified demotes a verified contact back to unverified', () => {
    recordIdentitySighting(USER, KEY1);
    markContactVerified(USER);
    unmarkContactVerified(USER);
    expect(recordIdentitySighting(USER, KEY1)).toBe('unverified');
  });

  it('forgetKnownIdentity makes the next sighting a fresh first-seen', () => {
    recordIdentitySighting(USER, KEY1);
    markContactVerified(USER);
    forgetKnownIdentity(USER);
    expect(localStorage.getItem('zc:known-identities')).not.toContain(KEY1);
    // New key now records cleanly as first sight
    expect(recordIdentitySighting(USER, KEY2)).toBe('unverified');
  });

  it('acceptChangedIdentity stores the new key, drops verification, returns unverified', () => {
    recordIdentitySighting(USER, KEY1);
    markContactVerified(USER);
    expect(acceptChangedIdentity(USER, KEY2)).toBe('unverified');
    // Stored key replaced…
    expect(peekIdentityStatus(USER, KEY2)).toBe('unverified');
    expect(peekIdentityStatus(USER, KEY1)).toBe('changed');
    // …and the verified flag cleared (accept ≠ re-verify)
    markContactVerified(USER);
    expect(peekIdentityStatus(USER, KEY2)).toBe('verified');
  });

  it('peekIdentityStatus does NOT record anything for unknown users', () => {
    expect(peekIdentityStatus(USER, KEY1)).toBe('unverified');
    expect(localStorage.getItem('zc:known-identities')).toBeNull();
    // A later record is still treated as the FIRST sighting
    expect(recordIdentitySighting(USER, KEY1)).toBe('unverified');
  });

  it('users are isolated from each other', () => {
    recordIdentitySighting('user-a', KEY1);
    markContactVerified('user-a');
    expect(peekIdentityStatus('user-b', KEY1)).toBe('unverified');
    expect(recordIdentitySighting('user-b', KEY1)).toBe('unverified');
    expect(peekIdentityStatus('user-a', KEY1)).toBe('verified');
  });

  it('degrades to empty state on corrupted localStorage JSON', () => {
    localStorage.setItem('zc:known-identities', '{not json');
    localStorage.setItem('zc:verified-contacts', 'also not json');
    // Corrupted stores read as empty: first sighting works again
    expect(recordIdentitySighting(USER, KEY1)).toBe('unverified');
    expect(peekIdentityStatus(USER, KEY1)).toBe('unverified');
  });

  it('ignores non-object known-identities payloads (e.g. a JSON string)', () => {
    localStorage.setItem('zc:known-identities', JSON.stringify('just a string'));
    expect(recordIdentitySighting(USER, KEY1)).toBe('unverified');
    expect(peekIdentityStatus(USER, KEY1)).toBe('unverified');
  });
});
