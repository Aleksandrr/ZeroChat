/**
 * Participant-management state and handlers for GroupChatInfo (user
 * search, add/remove, role change via the command bus). Extracted from
 * GroupChatInfo.tsx (RULES.md §1.11).
 */

import { useState } from 'react';

import { toast } from '@/components/ui/toast';
import { t } from '@/i18n';
import { chatService } from '@/services/chat-service';
import type { User, UserRole } from '@/types';

export interface UseGroupParticipantsParams {
  chatId: string;
  reload: () => void;
  addParticipant: (chatId: string, userId: string, role?: UserRole) => Promise<void>;
  removeParticipant: (chatId: string, userId: string) => Promise<void>;
  updateParticipantRole: (chatId: string, userId: string, newRole: UserRole) => Promise<void>;
}

export function useGroupParticipants({ chatId, reload, addParticipant, removeParticipant, updateParticipantRole }: UseGroupParticipantsParams) {
  const [showAddParticipant, setShowAddParticipant] = useState(false);
  const [newParticipantUsername, setNewParticipantUsername] = useState('');
  const [addingParticipant, setAddingParticipant] = useState(false);
  const [searchingUser, setSearchingUser] = useState(false);
  const [foundUser, setFoundUser] = useState<User | null>(null);

  const handleSearchUser = async () => {
    if (!newParticipantUsername.trim()) return;

    setSearchingUser(true);
    try {
      const results = await chatService.searchUsers(newParticipantUsername.trim());
      const found = results[0];
      if (found) {
        setFoundUser({
          id: found.id,
          username: found.username,
          displayName: found.displayName || found.username,
          avatar: found.avatar,
          status: found.status || 'offline',
        } as User);
      } else {
        setFoundUser(null);
      }
    } catch (error) {
      console.error('Failed to search user:', error);
      setFoundUser(null);
    } finally {
      setSearchingUser(false);
    }
  };

  // Role change via command bus — invoked by GroupMemberItem dropdown.
  const handleRoleChange = async (userId: string, newRole: UserRole) => {
    try {
      await updateParticipantRole(chatId, userId, newRole);
      toast.success(t('dialogs.groupInfo.roleUpdated'));
      reload();
    } catch (err) {
      console.error('[GroupChatInfo] Failed to update role:', err);
      const message = err instanceof Error ? err.message : t('dialogs.groupInfo.roleUpdateFailed');
      toast.error(t('common.error'), message);
    }
  };

  // Remove a participant via command bus.
  const handleRemoveParticipant = async (userId: string) => {
    try {
      await removeParticipant(chatId, userId);
      toast.success(t('dialogs.groupInfo.participantRemoved'));
      reload();
    } catch (err) {
      console.error('[GroupChatInfo] Failed to remove participant:', err);
      const message = err instanceof Error ? err.message : t('dialogs.groupInfo.participantRemoveFailed');
      toast.error(t('common.error'), message);
    }
  };

  // Add a participant via command bus (after a user-search step).
  const handleAddParticipant = async () => {
    if (!foundUser) return;
    setAddingParticipant(true);
    try {
      await addParticipant(chatId, foundUser.id, 'MEMBER');
      toast.success(t('dialogs.groupInfo.participantAdded'));
      setShowAddParticipant(false);
      setNewParticipantUsername('');
      setFoundUser(null);
      reload();
    } catch (err) {
      console.error('[GroupChatInfo] Failed to add participant:', err);
      const message = err instanceof Error ? err.message : t('dialogs.groupInfo.participantAddFailed');
      toast.error(t('common.error'), message);
    } finally {
      setAddingParticipant(false);
    }
  };

  return {
    showAddParticipant,
    setShowAddParticipant,
    newParticipantUsername,
    setNewParticipantUsername,
    addingParticipant,
    searchingUser,
    foundUser,
    handleSearchUser,
    handleAddParticipant,
    handleRoleChange,
    handleRemoveParticipant,
    setFoundUser,
  };
}
