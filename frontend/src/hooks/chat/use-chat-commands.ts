/**
 * Command-bus methods for chats and messages: mute/archive/pin chats,
 * leave/delete chats, delete/edit/pin/react messages (optimistic +
 * rollback) and clear. Extracted from useChatMessages.ts (RULES.md §1.11);
 * logic preserved verbatim.
 *
 * Directives 2026-09-24 (#62): system.export_chat and system.report_message
 * removed — chat export is built client-side (lib/export/chat-export.ts),
 * reports have no moderation inbox.
 */

import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useRef } from 'react';

import { toast } from '@/components/ui/toast';
import { t } from '@/i18n';
import { chatListCoordinator } from '@/lib/chat-coordinator';
import type { CommandBus } from '@/lib/command-bus';
import {
  deleteMessage as deleteMessageFromDB,
  deleteReaction,
  getMessage,
  pinMessage as pinMessageInDB,
  storeMessage,
  storeReaction,
  unpinMessage as unpinMessageInDB,
  updateChatMuteStatus,
  updateChatPinStatus,
  updateMessageContent,
} from '@/lib/messages/db';
import { queryKeys } from '@/queries/keys';
import type { Chat, User } from '@/types';

export interface UseChatCommandsDeps {
  commandBus: CommandBus | null;
  user: User | null | undefined;
  chats: Chat[];
  activeChat: Chat | null;
  setChats: React.Dispatch<React.SetStateAction<Chat[]>>;
  setActiveChat: React.Dispatch<React.SetStateAction<Chat | null>>;
}

export function useChatCommands({ commandBus, user, chats, activeChat, setChats, setActiveChat }: UseChatCommandsDeps) {
  const queryClient = useQueryClient();

  /**
   * Per-user chat state (mute/archive) must reach ALL THREE chat lists:
   * ChatContext state, the TanStack Query cache (ChatList reads THIS) and
   * the coordinator's in-memory cache (otherwise the next getChats() within
   * its 60s STALE_TIME would undo the update). Same pattern as
   * ws-incoming-message.ts — without it the sidebar stays stale until F5.
   */
  const applyPerUserChatPatch = useCallback((patch: (chat: Chat) => Chat) => {
    const updater = (prev: Chat[]) => prev.map(patch);
    setChats(updater);
    queryClient.setQueryData<Chat[]>(queryKeys.chats.lists(), (prev) =>
      prev ? updater(prev) : prev,
    );
    chatListCoordinator.patchChats(updater);
  }, [queryClient, setChats]);

  // Throttle map for reactToMessage: key=`${messageId}:${emoji}:${add}` -> last-call timestamp.
  // Using a ref so the map survives useCallback identity changes.
  const reactThrottleRef = useRef<Map<string, number>>(new Map());

  // Chat management commands via Command Bus
  const muteChat = useCallback(async (chatId: string, mutedUntil?: number | null) => {
    if (!commandBus) throw new Error('CommandBus not available');
    await commandBus.sendCommand(
      'chat.mute',
      {
        chatId,
        mutedUntil: mutedUntil ? new Date(mutedUntil).toISOString() : null,
      },
      { encrypt: false }
    );
    // Optimistic update (triple-cache — см. applyPerUserChatPatch)
    applyPerUserChatPatch(chat =>
      chat.id === chatId ? { ...chat, isMuted: true, mutedUntil: mutedUntil ?? undefined } : chat
    );
    // Локальная персистентность (best-effort, feature: notifications/mutes):
    // серверный echo chat.mute синхронизирует только ДРУГИЕ устройства,
    // поэтому пишем мьют в локальные метаданные здесь — иначе сервис
    // уведомлений на этом устройстве не увидит мьют до полной перезагрузки.
    // Метаданных может ещё не быть (новый чат) — сервер остаётся источником правды.
    try {
      await updateChatMuteStatus(chatId, mutedUntil ?? null);
    } catch { /* метаданных ещё нет — игнорируем */ }
  }, [commandBus, applyPerUserChatPatch]);

  const unmuteChat = useCallback(async (chatId: string) => {
    if (!commandBus) throw new Error('CommandBus not available');
    await commandBus.sendCommand(
      'chat.unmute',
      { chatId },
      { encrypt: false }
    );
    // Optimistic update (triple-cache — см. applyPerUserChatPatch)
    applyPerUserChatPatch(chat =>
      chat.id === chatId ? { ...chat, isMuted: false, mutedUntil: undefined } : chat
    );
    // Локальная персистентность — зеркально muteChat (см. комментарий выше)
    try {
      await updateChatMuteStatus(chatId, null);
    } catch { /* метаданных ещё нет — игнорируем */ }
  }, [commandBus, applyPerUserChatPatch]);

  const archiveChat = useCallback(async (chatId: string) => {
    if (!commandBus) throw new Error('CommandBus not available');
    await commandBus.sendCommand(
      'chat.archive',
      { chatId },
      { encrypt: false }
    );
    // Optimistic update (triple-cache — см. applyPerUserChatPatch):
    // ChatList рендерится из query-кеша, без патча секция «Архив» не
    // обновится до F5.
    applyPerUserChatPatch(chat =>
      chat.id === chatId ? { ...chat, isArchived: true } : chat
    );
  }, [commandBus, applyPerUserChatPatch]);

  const unarchiveChat = useCallback(async (chatId: string) => {
    if (!commandBus) throw new Error('CommandBus not available');
    await commandBus.sendCommand(
      'chat.unarchive',
      { chatId },
      { encrypt: false }
    );
    // Optimistic update (triple-cache — см. applyPerUserChatPatch)
    applyPerUserChatPatch(chat =>
      chat.id === chatId ? { ...chat, isArchived: false } : chat
    );
  }, [commandBus, applyPerUserChatPatch]);

  // Per-user пин (директива 2026-09-24): приковывает чат к верху списка
  // пользователя. Паттерн archive: команда + тройной апдэт кешей — иначе
  // сортировка ChatList (pinned-first) не сдвинется до F5.
  const pinChat = useCallback(async (chatId: string) => {
    if (!commandBus) throw new Error('CommandBus not available');
    await commandBus.sendCommand(
      'chat.pin',
      { chatId },
      { encrypt: false }
    );
    applyPerUserChatPatch(chat =>
      chat.id === chatId ? { ...chat, isPinned: true } : chat
    );
    // Локальная персистентность (best-effort): серверный echo chat.pin
    // синхронизирует только ДРУГИЕ устройства этого же пользователя.
    try {
      await updateChatPinStatus(chatId, true);
    } catch { /* метаданных ещё нет — сервер остаётся источником правды */ }
  }, [commandBus, applyPerUserChatPatch]);

  const unpinChat = useCallback(async (chatId: string) => {
    if (!commandBus) throw new Error('CommandBus not available');
    await commandBus.sendCommand(
      'chat.unpin',
      { chatId },
      { encrypt: false }
    );
    applyPerUserChatPatch(chat =>
      chat.id === chatId ? { ...chat, isPinned: false } : chat
    );
    try {
      await updateChatPinStatus(chatId, false);
    } catch { /* зеркально pinChat */ }
  }, [commandBus, applyPerUserChatPatch]);

  const leaveChat = useCallback(async (chatId: string) => {
    if (!commandBus) throw new Error('CommandBus not available');
    if (!user) throw new Error('User not available');
    try {
      await commandBus.sendCommand(
        'chat.leave',
        { chatId, userId: user.id },
        { encrypt: false }
      );
      // Optimistic update - remove from list
      setChats(prev => prev.filter(chat => chat.id !== chatId));
      if (activeChat?.id === chatId) {
        setActiveChat(null);
      }
    } catch (err) {
      console.error('[useChatMessages] leaveChat failed:', err);
      toast.error(t('messages.leaveChatFailed'), err instanceof Error ? err.message : undefined);
      throw err;
    }
  }, [commandBus, setChats, activeChat, setActiveChat, user]);

  const deleteChat = useCallback(async (chatId: string, deleteMessages = true) => {
    if (!commandBus) throw new Error('CommandBus not available');
    await commandBus.sendCommand(
      'chat.delete',
      { chatId, deleteMessages },
      { encrypt: false }
    );
    // Clean up deleter's IndexedDB immediately
    try {
      const { deleteChatMessages: delMsgs, deleteChatAttachments: delAtts, deleteChatMetadata: delMeta } = await import('@/lib/messages');
      await Promise.all([
        delMsgs(chatId),
        delAtts(chatId),
        delMeta(chatId),
      ]);
    } catch (error) {
      console.error('[deleteChat] Failed to clean up IndexedDB:', error);
    }
    // Remove from local state
    setChats(prev => prev.filter(chat => chat.id !== chatId));
    if (activeChat?.id === chatId) {
      setActiveChat(null);
    }
  }, [commandBus, setChats, activeChat, setActiveChat]);

  // Helper function to get recipient ID for a chat (for P2P encryption)
  const getChatRecipientId = useCallback((chatId: string): string => {
    const chat = chats.find(c => c.id === chatId);
    if (!chat) throw new Error(`Chat ${chatId} not found`);
    if (chat.type === 'private') {
      const recipient = chat.participants.find(p => p.id !== user?.id);
      return recipient?.id || '';
    }
    // For group chats, commands are server-mediated (encrypt: false)
    return '';
  }, [chats, user]);

  // E2EE-шифрование команды нужно ТОЛЬКО для приватных чатов (P2P-конверт
  // под получателя). Групповые команды — server-mediated: сервер должен
  // читать payload для прав и рассылки. БАГ-ФИКС (итерация #56): раньше
  // delete/edit в группе уходили с encrypt:true и ПУСТЫМ recipientId —
  // sendCommand кидал «Encryption requires recipientId», и «удалить для
  // всех»/редактирование в группах не работали вовсе.
  const isPrivateChat = useCallback((chatId: string): boolean => {
    return chats.find(c => c.id === chatId)?.type === 'private';
  }, [chats]);

  // Command Bus methods
  const deleteMessage = useCallback(async (messageId: string, chatId: string, deleteForEveryone: boolean) => {
    if (!commandBus) throw new Error('CommandBus not available');

    // 1. Snapshot for rollback
    let snapshot: Awaited<ReturnType<typeof getMessage>> | undefined;
    try {
      snapshot = await getMessage(messageId);
    } catch { /* best-effort */ }

    // 2. Optimistic: delete from local IndexedDB immediately
    try { await deleteMessageFromDB(messageId); } catch { /* best-effort */ }
    void queryClient.invalidateQueries({ queryKey: queryKeys.messages.chat(chatId) });

    // 3. Send command + rollback on failure
    const p2pEncrypted = deleteForEveryone && isPrivateChat(chatId);
    try {
      await commandBus.sendCommand(
        'message.delete',
        {
          messageId,
          chatId,
          deleteForEveryone,
        },
        {
          encrypt: p2pEncrypted,
          recipientId: p2pEncrypted ? getChatRecipientId(chatId) : undefined,
        }
      );
    } catch (err) {
      console.error('[useChatMessages] deleteMessage failed:', err);
      if (snapshot) {
        try { await storeMessage(snapshot); } catch { /* best-effort */ }
        void queryClient.invalidateQueries({ queryKey: queryKeys.messages.chat(chatId) });
      }
      toast.error(t('messages.deleteFailed'), err instanceof Error ? err.message : undefined);
      throw err;
    }
  }, [commandBus, getChatRecipientId, isPrivateChat, queryClient]);

  const editMessage = useCallback(async (messageId: string, chatId: string, content: string) => {
    if (!commandBus) throw new Error('CommandBus not available');

    // 1. Snapshot for rollback
    let snapshot: Awaited<ReturnType<typeof getMessage>> | undefined;
    try {
      snapshot = await getMessage(messageId);
    } catch { /* best-effort */ }

    // 2. Optimistic: update local IndexedDB immediately
    const editTimestamp = Date.now();
    try { await updateMessageContent(messageId, content, editTimestamp); } catch { /* best-effort */ }
    void queryClient.invalidateQueries({ queryKey: queryKeys.messages.chat(chatId) });

    // 3. Send command + rollback on failure (группы — server-mediated, см.
    // isPrivateChat: E2EE-конверт только для приватных чатов)
    const p2pEncrypted = isPrivateChat(chatId);
    try {
      await commandBus.sendCommand(
        'message.edit',
        {
          messageId,
          chatId,
          content,
          editTimestamp,
        },
        {
          encrypt: p2pEncrypted,
          recipientId: p2pEncrypted ? getChatRecipientId(chatId) : undefined,
        }
      );
    } catch (err) {
      console.error('[useChatMessages] editMessage failed:', err);
      if (snapshot) {
        try { await storeMessage(snapshot); } catch { /* best-effort */ }
        void queryClient.invalidateQueries({ queryKey: queryKeys.messages.chat(chatId) });
      }
      toast.error(t('messages.editFailed'), err instanceof Error ? err.message : undefined);
      throw err;
    }
  }, [commandBus, getChatRecipientId, isPrivateChat, queryClient]);

  const pinMessage = useCallback(async (messageId: string, chatId: string) => {
    if (!commandBus) throw new Error('CommandBus not available');

    // 1. Snapshot for rollback
    let snapshot: Awaited<ReturnType<typeof getMessage>> | undefined;
    try {
      snapshot = await getMessage(messageId);
    } catch { /* best-effort */ }

    // 2. Optimistic: pin in local IndexedDB immediately
    const pinTimestamp = Date.now();
    try { await pinMessageInDB(messageId, pinTimestamp); } catch { /* best-effort */ }
    void queryClient.invalidateQueries({ queryKey: queryKeys.messages.chat(chatId) });

    // 3. Send command + rollback on failure
    try {
      await commandBus.sendCommand(
        'message.pin',
        {
          messageId,
          chatId,
          pinTimestamp,
        },
        { encrypt: false }
      );
    } catch (err) {
      console.error('[useChatMessages] pinMessage failed:', err);
      if (snapshot) {
        try { await storeMessage(snapshot); } catch { /* best-effort */ }
        void queryClient.invalidateQueries({ queryKey: queryKeys.messages.chat(chatId) });
      }
      toast.error(t('messages.pinFailed'), err instanceof Error ? err.message : undefined);
      throw err;
    }
  }, [commandBus, queryClient]);

  const unpinMessage = useCallback(async (messageId: string, chatId: string) => {
    if (!commandBus) throw new Error('CommandBus not available');

    // 1. Snapshot for rollback
    let snapshot: Awaited<ReturnType<typeof getMessage>> | undefined;
    try {
      snapshot = await getMessage(messageId);
    } catch { /* best-effort */ }

    // 2. Optimistic: unpin in local IndexedDB immediately
    try { await unpinMessageInDB(messageId); } catch { /* best-effort */ }
    void queryClient.invalidateQueries({ queryKey: queryKeys.messages.chat(chatId) });

    // 3. Send command + rollback on failure
    try {
      await commandBus.sendCommand(
        'message.unpin',
        {
          messageId,
          chatId,
        },
        { encrypt: false }
      );
    } catch (err) {
      console.error('[useChatMessages] unpinMessage failed:', err);
      if (snapshot) {
        try { await storeMessage(snapshot); } catch { /* best-effort */ }
        void queryClient.invalidateQueries({ queryKey: queryKeys.messages.chat(chatId) });
      }
      toast.error(t('messages.unpinFailed'), err instanceof Error ? err.message : undefined);
      throw err;
    }
  }, [commandBus, queryClient]);

  const reactToMessage = useCallback(async (messageId: string, chatId: string, emoji: string, add: boolean) => {
    if (!commandBus) throw new Error('CommandBus not available');
    if (!user) throw new Error('User not available');
    const command = add ? 'message.react' : 'message.unreact';

    // Throttle: prevent rapid-fire commands (min 100ms between same message+emoji+action).
    // Uses a ref-held Map so the throttle state survives useCallback identity changes.
    const throttleKey = `${messageId}:${emoji}:${add}`;
    const lastCall = reactThrottleRef.current.get(throttleKey) ?? 0;
    if (Date.now() - lastCall < 100) {
      console.warn('[useChatMessages] Reaction command throttled');
      return;
    }
    reactThrottleRef.current.set(throttleKey, Date.now());

    // Optimistic update - update local IndexedDB immediately
    try {
      if (add) {
        await storeReaction(messageId, user.id, emoji);
      } else {
        await deleteReaction(messageId, user.id, emoji);
      }
      // Invalidate messages query to trigger refetch with updated reactions
      void queryClient.invalidateQueries({ queryKey: queryKeys.messages.chat(chatId) });
    } catch (error) {
      console.error('[useChatMessages] Failed to update reaction locally:', error);
      // Continue to send command anyway - server will sync later
    }

    // Send command + rollback optimistic change on failure
    const payload: Record<string, unknown> = {
      messageId,
      chatId,
      emoji,
      userId: user.id, // Всегда добавляем userId для валидации на сервере
    };
    if (add) {
      payload.add = true;
    }

    try {
      await commandBus.sendCommand(
        command,
        payload,
        { encrypt: false }
      );
    } catch (err) {
      console.error('[useChatMessages] reactToMessage failed:', err);
      // Rollback optimistic update
      try {
        if (add) {
          await deleteReaction(messageId, user.id, emoji);
        } else {
          await storeReaction(messageId, user.id, emoji);
        }
        void queryClient.invalidateQueries({ queryKey: queryKeys.messages.chat(chatId) });
      } catch { /* best-effort */ }
      toast.error(t('messages.reactFailed'), err instanceof Error ? err.message : undefined);
      throw err;
    }
  }, [commandBus, queryClient, user]);

  // System commands
  const clearChat = useCallback(async (chatId: string) => {
    if (!commandBus) throw new Error('CommandBus not available');
    await commandBus.sendCommand(
      'system.clear_chat',
      { chatId, clearFor: 'everyone' },
      { encrypt: false }
    );
    // Clear local messages cache
    queryClient.removeQueries({ queryKey: queryKeys.messages.chat(chatId) });
  }, [commandBus, queryClient]);

  // exportChat (server-relay) and reportMessage removed (directive
  // 2026-09-24, #62): the export now lives in lib/export/chat-export.ts
  // and is invoked lazily from ChatHeader; reports have no inbox.

  return {
    muteChat,
    unmuteChat,
    archiveChat,
    unarchiveChat,
    pinChat,
    unpinChat,
    leaveChat,
    deleteChat,
    getChatRecipientId,
    deleteMessage,
    editMessage,
    pinMessage,
    unpinMessage,
    reactToMessage,
    clearChat,
  };
}
