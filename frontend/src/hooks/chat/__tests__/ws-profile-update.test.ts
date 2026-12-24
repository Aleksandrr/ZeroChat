/**
 * ws-profile-update tests — 'profile_update' WS event handler (avatar system).
 *
 * createProfileUpdateHandler applies live avatar / displayName / username
 * changes to the chat list, the IndexedDB user cache and contact records,
 * and refreshes cached user queries. We verify the contract directly:
 *
 *   - invalid payload (no userId) is dropped with a warning;
 *   - the participant entry is patched in every chat the user is in;
 *   - a no-op update keeps the SAME array reference (React re-render skip);
 *   - avatar:null clears the cached avatar (undefined on the participant);
 *   - the user cache receives identity fields, the contact record receives
 *     only server-owned fields (username/avatar — NOT displayName, which is
 *     the contact owner's personal label);
 *   - cached user queries are invalidated;
 *   - a failed contact update (not a contact) is swallowed.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Chat, User } from '@/types';

const updateCachedUserFields = vi.fn().mockResolvedValue(undefined);
const updateContact = vi.fn().mockResolvedValue(undefined);

vi.mock('@/lib/messages/db', () => ({
  updateCachedUserFields: (...args: unknown[]) => updateCachedUserFields(...args),
  updateContact: (...args: unknown[]) => updateContact(...args),
}));

const invalidateQueries = vi.fn();

vi.mock('@/queries', () => ({
  queryKeys: {
    users: {
      all: ['users'] as const,
    },
  },
}));

import { createProfileUpdateHandler } from '../ws-profile-update';

function makeParticipant(overrides: Partial<User> = {}): User {
  return {
    id: 'user-1',
    username: 'alice',
    displayName: 'Alice',
    avatar: 'data:image/png;base64,OLD',
    ...overrides,
  };
}

function makeChat(participants: User[]): Chat {
  return {
    id: 'chat-1',
    participants,
  } as unknown as Chat;
}

describe('createProfileUpdateHandler', () => {
  beforeEach(() => {
    updateCachedUserFields.mockClear();
    updateContact.mockClear().mockResolvedValue(undefined);
    invalidateQueries.mockClear();
  });

  it('drops a payload without userId and touches nothing', () => {
    const setChats = vi.fn();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const handler = createProfileUpdateHandler({
      setChats: setChats as never,
      queryClient: { invalidateQueries } as never,
    });

    handler(undefined);
    handler(null);
    handler({ username: 'ghost' });

    expect(setChats).not.toHaveBeenCalled();
    expect(updateCachedUserFields).not.toHaveBeenCalled();
    expect(updateContact).not.toHaveBeenCalled();
    expect(invalidateQueries).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(3);
    warn.mockRestore();
  });

  it('patches the participant entry in every chat the user participates in', () => {
    const chats = [
      makeChat([
        makeParticipant(),
        makeParticipant({ id: 'user-2', username: 'bob' }),
      ]),
      makeChat([makeParticipant({ id: 'user-3', username: 'carol' })]),
    ];
    const setChats = vi.fn((updater: (prev: Chat[]) => Chat[]) => updater(chats));
    const handler = createProfileUpdateHandler({
      setChats: setChats as never,
      queryClient: { invalidateQueries } as never,
    });

    handler({
      userId: 'user-1',
      displayName: 'Alice Cooper',
      avatar: 'data:image/png;base64,NEW',
    });

    const next = setChats.mock.results[0]!.value as Chat[];
    // Patched in chat-1.
    expect(next[0]!.participants[0]).toMatchObject({
      id: 'user-1',
      displayName: 'Alice Cooper',
      avatar: 'data:image/png;base64,NEW',
    });
    // Other participants untouched.
    expect(next[0]!.participants[1]).toMatchObject({ id: 'user-2', username: 'bob' });
    // chat-2 has no such participant — same object reference back.
    expect(next[1]).toBe(chats[1]);
    // Persistence + query refresh.
    expect(updateCachedUserFields).toHaveBeenCalledWith('user-1', {
      displayName: 'Alice Cooper',
      avatar: 'data:image/png;base64,NEW',
    });
    expect(updateContact).toHaveBeenCalledWith('user-1', {
      avatar: 'data:image/png;base64,NEW',
    });
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['users'] });
  });

  it('keeps the same array reference when nothing actually changes', () => {
    const chats = [makeChat([makeParticipant()])];
    const setChats = vi.fn((updater: (prev: Chat[]) => Chat[]) => updater(chats));
    const handler = createProfileUpdateHandler({
      setChats: setChats as never,
      queryClient: { invalidateQueries } as never,
    });

    // Same values as the participant already has.
    handler({
      userId: 'user-1',
      displayName: 'Alice',
      avatar: 'data:image/png;base64,OLD',
    });

    expect(setChats.mock.results[0]!.value).toBe(chats);
  });

  it('clears the avatar with null and syncs the caches', () => {
    const chats = [makeChat([makeParticipant()])];
    const setChats = vi.fn((updater: (prev: Chat[]) => Chat[]) => updater(chats));
    const handler = createProfileUpdateHandler({
      setChats: setChats as never,
      queryClient: { invalidateQueries } as never,
    });

    handler({ userId: 'user-1', avatar: null });

    const next = setChats.mock.results[0]!.value as Chat[];
    expect(next[0]!.participants[0]!.avatar).toBeUndefined();
    // null on the wire → cached as null (cleared).
    expect(updateCachedUserFields).toHaveBeenCalledWith('user-1', { avatar: null });
    expect(updateContact).toHaveBeenCalledWith('user-1', { avatar: null });
  });

  it('sends username changes to the contact record, but not displayName', () => {
    const setChats = vi.fn();
    const handler = createProfileUpdateHandler({
      setChats: setChats as never,
      queryClient: { invalidateQueries } as never,
    });

    handler({ userId: 'user-1', username: 'alice2', displayName: 'Personal' });

    expect(updateCachedUserFields).toHaveBeenCalledWith('user-1', {
      username: 'alice2',
      displayName: 'Personal',
    });
    const contactArg = updateContact.mock.calls[0]![1] as Record<string, unknown>;
    expect(contactArg).toEqual({ username: 'alice2' });
    expect(contactArg).not.toHaveProperty('displayName');
  });

  it('swallows a failed contact update (user is not a contact)', () => {
    updateContact.mockRejectedValueOnce(new Error('not a contact'));
    const setChats = vi.fn();
    const handler = createProfileUpdateHandler({
      setChats: setChats as never,
      queryClient: { invalidateQueries } as never,
    });

    expect(() => handler({ userId: 'user-1', avatar: 'data:image/png;base64,NEW' })).not.toThrow();
  });
});
