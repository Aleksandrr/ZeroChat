/**
 * Unit tests for the pure group-call helpers (grid layout, duration
 * formatting, room naming, participant labels, initials).
 */
import { describe, expect, it } from 'vitest';

import {
  formatGroupCallDuration,
  GROUP_CALL_RING_TIMEOUT_MS,
  groupCallRoomName,
  initialsOf,
  participantGridClass,
  participantLabel,
} from '@/lib/livekit/group-call-utils';

describe('formatGroupCallDuration', () => {
  it('formats seconds as m:ss', () => {
    expect(formatGroupCallDuration(0)).toBe('0:00');
    expect(formatGroupCallDuration(5)).toBe('0:05');
    expect(formatGroupCallDuration(65)).toBe('1:05');
    expect(formatGroupCallDuration(600)).toBe('10:00');
    expect(formatGroupCallDuration(3671)).toBe('61:11');
  });
});

describe('participantGridClass', () => {
  it('uses a single full tile for 0-1 participants', () => {
    expect(participantGridClass(0)).toBe('grid-cols-1 grid-rows-1');
    expect(participantGridClass(1)).toBe('grid-cols-1 grid-rows-1');
  });

  it('splits two participants side by side on wide screens', () => {
    expect(participantGridClass(2)).toContain('sm:grid-cols-2');
  });

  it('uses a 2x2 grid for 3-4 participants', () => {
    expect(participantGridClass(3)).toBe('grid-cols-2 grid-rows-2');
    expect(participantGridClass(4)).toBe('grid-cols-2 grid-rows-2');
  });

  it('grows the grid for 5+ participants', () => {
    expect(participantGridClass(6)).toContain('sm:grid-cols-3');
    expect(participantGridClass(9)).toContain('sm:grid-cols-4');
  });
});

describe('groupCallRoomName', () => {
  it('mirrors the backend derivation (routes/calls.ts)', () => {
    expect(groupCallRoomName('cmt8d6zfg0000gdo2ngcndgax')).toBe(
      'groupcall_cmt8d6zfg0000gdo2ngcndgax',
    );
  });

  it('is safe for LiveKit room naming (alnum only)', () => {
    const name = groupCallRoomName('abc123');
    expect(name).toMatch(/^[a-zA-Z0-9_-]+$/);
  });
});

describe('participantLabel', () => {
  it('handles empty lists', () => {
    expect(participantLabel([])).toBe('никого');
  });

  it('lists up to three names directly', () => {
    expect(
      participantLabel([{ username: 'alice' }, { username: 'bob' }]),
    ).toBe('alice, bob');
  });

  it('truncates with a +N suffix beyond three', () => {
    expect(
      participantLabel([
        { username: 'a' },
        { username: 'b' },
        { username: 'c' },
        { username: 'd' },
        { username: 'e' },
      ]),
    ).toBe('a, b, c +2');
  });
});

describe('initialsOf', () => {
  it('takes the first two letters of a single name', () => {
    expect(initialsOf('carol')).toBe('CA');
  });

  it('combines first letters of first and last words', () => {
    expect(initialsOf('Alice Smith')).toBe('AS');
  });

  it('handles empty input', () => {
    expect(initialsOf('   ')).toBe('?');
  });
});

describe('GROUP_CALL_RING_TIMEOUT_MS', () => {
  it('matches the 1:1 call ring timeout (60s)', () => {
    expect(GROUP_CALL_RING_TIMEOUT_MS).toBe(60_000);
  });
});
