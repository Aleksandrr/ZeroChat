/**
 * profile_update WS event handler (feature: avatar system).
 *
 * Extracted from useChatWebSocket.ts (RULES.md §1.11): applies live
 * avatar / displayName / username changes to chats, the IndexedDB user
 * cache and contact records, and refreshes cached user queries.
 */

import type { QueryClient } from '@tanstack/react-query';

import { cacheAvatar } from '@/lib/avatar/avatar-cache';
import { updateCachedUserFields, updateContact } from '@/lib/messages/db';
import { queryKeys } from '@/queries/keys';
import type { Chat, User } from '@/types';

export interface ProfileUpdateEvent {
  userId?: string;
  username?: string;
  displayName?: string | null;
  avatar?: string | null;
}

export interface ProfileUpdateDeps {
  setChats: React.Dispatch<React.SetStateAction<Chat[]>>;
  queryClient: QueryClient;
}

/**
 * Patch the participant entry in every chat the user participates in.
 * Returns the same array reference when nothing actually changed.
 */
function patchChats(
  prev: Chat[],
  userId: string,
  fields: Partial<Pick<User, 'username' | 'displayName' | 'avatar'>>,
): Chat[] {
  let hasChanges = false;
  const updatedChats = prev.map(chat => {
    const participantIndex = chat.participants.findIndex(p => p.id === userId);
    if (participantIndex === -1 || !chat.participants[participantIndex]) return chat;

    const participant = chat.participants[participantIndex];
    const nextParticipant = { ...participant, ...fields } as User;

    if (
      nextParticipant.username === participant.username &&
      nextParticipant.displayName === participant.displayName &&
      nextParticipant.avatar === participant.avatar
    ) {
      return chat;
    }

    hasChanges = true;
    const updatedParticipants = [...chat.participants];
    updatedParticipants[participantIndex] = nextParticipant;
    return { ...chat, participants: updatedParticipants };
  });

  return hasChanges ? updatedChats : prev;
}

/** Build the useChatWebSocket-compatible handler (stable identity via deps). */
export function createProfileUpdateHandler({ setChats, queryClient }: ProfileUpdateDeps) {
  return (data: ProfileUpdateEvent | undefined | null): void => {
    if (!data?.userId) {
      console.warn('[ws-profile-update] Received invalid profile_update data:', data);
      return;
    }
    const { userId, username, displayName, avatar } = data;

    // 1. Live lists: patch the participant entry in every affected chat.
    setChats(prev =>
      patchChats(prev, userId, {
        ...(username !== undefined && { username }),
        ...(displayName !== undefined && { displayName: displayName ?? undefined }),
        ...(avatar !== undefined && { avatar: avatar ?? undefined }),
      }),
    );

    // 2. Persistence: IndexedDB user cache (full identity fields) + contact
    // record (server-owned username/avatar only — displayName there is the
    // user's own label). Best effort: idempotent, safe to skip on failure.
    const cacheFields = {
      ...(username !== undefined && { username }),
      ...(displayName !== undefined && { displayName }),
      ...(avatar !== undefined && { avatar }),
    };
    const contactFields = {
      ...(username !== undefined && { username }),
      ...(avatar !== undefined && { avatar }),
    };
    void updateCachedUserFields(userId, cacheFields).catch(() => {
      /* offline cache refresh is best-effort */
    });
    void updateContact(userId, contactFields).catch(() => {
      /* not a contact — fine */
    });

    // 2b. Клиентский кеш аватарок (директива 2026-09-22): живое
    // обновление/удаление записи этой же сущности. Best-effort.
    if (avatar !== undefined) {
      void cacheAvatar('user', userId, avatar).catch(() => {
        /* кеш — только ускорялка */
      });
    }

    // 3. React Query: cached user lookups re-render from the fresh data
    // (contacts UI reads IndexedDB on open — no live query to invalidate).
    void queryClient.invalidateQueries({ queryKey: queryKeys.users.all });
  };
}
