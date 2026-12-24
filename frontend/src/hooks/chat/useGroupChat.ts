/**
 * useGroupChat - Hook for managing group chat functionality
 * Extracted from ChatContext.tsx
 */
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect } from 'react';

import type { SignalContextType } from '@/contexts/SignalContext';
import type { WebSocketContextType } from '@/contexts/WebSocketContext';
import { useWebSocketContext } from '@/contexts/WebSocketContext';
import { deleteChatAttachments,deleteChatMessages, deleteChatMetadata } from '@/lib/messages/db';
import * as signalLib from '@/lib/signal';
import { base64ToUint8Array, uint8ArrayToBase64 } from '@/lib/utils/buffer';
import { queryKeys } from '@/queries/keys';
 import type { Chat, User, UserRole } from '@/types';
 import type { GroupMessagePayload, GroupSyncPayload } from '@/types/chat';

import { processGroupMessage } from './group-message-handler';

interface UseGroupChatOptions {
  signal: SignalContextType;
  setChats: React.Dispatch<React.SetStateAction<Chat[]>>;
  activeChatRef?: React.MutableRefObject<Chat | null>;
  currentUserId: string; // Add current user ID to check if sender is self
  ws: WebSocketContextType; // WebSocket context for sending mark read
  chats: Chat[]; // Chat list for resolving sender usernames
}

export function useGroupChat({ signal, setChats, activeChatRef, currentUserId, ws, chats }: UseGroupChatOptions) {
  const queryClient = useQueryClient();
  const { commandBus } = useWebSocketContext();

   // Handle group sync (Sender Key sync between own devices)
   const handleGroupSync = useCallback(async (payload: GroupSyncPayload) => {
     if (!signal.isInitialized) {
       console.warn('[useGroupChat] Signal not initialized, dropping group sync');
       return;
     }

     try {
       // Convert senderKey from base64 to Uint8Array
       const senderKeyBytes = base64ToUint8Array(payload.senderKey);
       // senderKeyId is now used as senderDeviceId
       const senderDeviceId = parseInt(payload.senderKeyId, 10) || 1;

       await signal.addSenderKey(
         payload.chatId,
         payload.senderUserId,
         senderDeviceId,
         senderKeyBytes
       );
     } catch (err) {
       console.error('[useGroupChat] Failed to import sender key:', err);
     }
   }, [signal]);

   // Handle group key update notifications
   const handleGroupKeyUpdate = useCallback(async (payload: GroupSyncPayload) => {
     if (!signal.isInitialized) {
       console.warn('[useGroupChat] Signal not initialized, dropping group key update');
       return;
     }

     try {
       // Convert senderKey from base64 to Uint8Array
       const senderKeyBytes = base64ToUint8Array(payload.senderKey);
       // senderKeyId is now used as senderDeviceId
       const senderDeviceId = parseInt(payload.senderKeyId, 10) || 1;

       await signal.addSenderKey(
         payload.chatId,
         payload.senderUserId,
         senderDeviceId,
         senderKeyBytes
       );
     } catch (err) {
       console.error('[useGroupChat] Failed to update sender key:', err);
     }
   }, [signal]);

    // Handle incoming group message (called only when Signal is ready, queue handled by useChatWebSocket)
    const handleGroupMessage = useCallback(
      (payload: GroupMessagePayload): Promise<boolean> =>
        processGroupMessage(payload, { signal, setChats, activeChatRef, currentUserId, ws, chats, queryClient }),
      [signal, setChats, queryClient, activeChatRef, currentUserId, ws, chats],
    );

  // SECURITY (P0-5): Rotate the local SenderKey for a group and broadcast
  // the new SKDM to the remaining participants via a group_message that
  // carries the SKDM as an attachment. Receivers will import the new SKDM
  // (see handleGroupMessage) before decrypting the body, so they can
  // immediately read the rotation notice and use the new chain going
  // forward.
  //
  // `reason` is included in the broadcast payload so recipients can log
  // why the rotation happened (it is NOT used for any security decision).
  const rotateAndBroadcastSenderKey = useCallback(async (
    chatId: string,
    reason: 'member_added' | 'member_removed' | 'manual',
  ): Promise<void> => {
    if (!signal.isInitialized) {
      console.warn('[useGroupChat] Signal not initialized — skipping SenderKey rotation');
      return;
    }
    if (!ws) {
      console.warn('[useGroupChat] WebSocket not available — skipping SKDM broadcast');
      return;
    }
    try {
      // Atomically archive the old SenderKey + mint a new one.
      const newSkdmBytes = await signalLib.rotateSenderKey(chatId);
      const newSkdmB64 = uint8ArrayToBase64(newSkdmBytes);

      // Encrypt a tiny rotation-notice message with the freshly-minted
      // sender key. Recipients will process the attached SKDM first
      // (handleGroupMessage imports it before decrypting), so this
      // message will decrypt cleanly under the new chain.
      const noticePayload = JSON.stringify({
        type: 'sender_key_rotation',
        reason,
        timestamp: Date.now(),
      });
      const encrypted = await signal.encryptGroupMessage(chatId, noticePayload);
      const contentB64 = uint8ArrayToBase64(encrypted.body);
      const senderDeviceId = String(signal.getDeviceId() ?? 1);
      const messageId = `skdm-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

      await ws.sendGroupMessage(
        chatId,
        currentUserId,
        senderDeviceId,
        contentB64,
        messageId,
        senderDeviceId, // senderKeyId (legacy field — re-used as device id)
        undefined, // replyTo
        undefined, // attachments
        newSkdmB64, // senderKeyDistribution — the new SKDM
        { senderKeyRotation: true, reason },
      );
    } catch (e) {
      console.error('[useGroupChat] SenderKey rotation failed:', e);
    }
  }, [signal, ws, currentUserId]);

  // Handle participant commands (add/remove/role_update)
  const handleParticipantCommand = useCallback(async (data: Record<string, unknown>) => {
    try {
      const event = data as {
        commandId?: string;
        commandType?: string;
        payload?: Record<string, unknown>;
        metadata?: { encrypted?: boolean };
        issuer?: { userId: string; deviceId: number };
      };

      const { commandType, payload } = event;
      if (!commandType || !payload) {
        console.warn('[useGroupChat] Invalid participant command:', event);
        return;
      }

      // Process participant commands
      switch (commandType) {
        case 'participant.add': {
          // Backend sends { chatId, userId, role } — NOT { chatId, user }
          const addPayload = payload as { chatId: string; userId: string; role?: string };
          setChats(prev => prev.map(chat => {
            if (chat.id !== addPayload.chatId) return chat;
            const exists = chat.participants.some(p => p.id === addPayload.userId);
            if (exists) return chat;
            const newUser: User = {
              id: addPayload.userId,
              username: '',
              displayName: '',
              status: 'offline',
            } as User;
            return {
              ...chat,
              participants: [...chat.participants, newUser],
              updatedAt: new Date().toISOString(),
            };
          }));
          void queryClient.invalidateQueries({ queryKey: queryKeys.chats.lists() });

          // SECURITY (P0-5): Rotate our SenderKey so the newly-added
          // participant cannot decrypt any historical group messages
          // (they have no SKDM yet) and receives a fresh chain going
          // forward. Other existing participants get the new SKDM via
          // the broadcast below.
          if (addPayload.userId !== currentUserId) {
            await rotateAndBroadcastSenderKey(addPayload.chatId, 'member_added');
          }
          break;
        }

        case 'participant.remove': {
          const removePayload = payload as { chatId: string; userId: string };
          // If the current user was removed, treat it like chat.leave
          if (removePayload.userId === currentUserId) {
            try {
              await deleteChatAttachments(removePayload.chatId);
              await deleteChatMessages(removePayload.chatId);
              await deleteChatMetadata(removePayload.chatId);
            } catch (e) {
              console.error('[useGroupChat] Failed to cleanup removed chat:', e);
            }
            setChats(prev => prev.filter(chat => chat.id !== removePayload.chatId));
            if (activeChatRef?.current?.id === removePayload.chatId && activeChatRef) {
              activeChatRef.current = null;
            }
          } else {
            setChats(prev => prev.map(chat => {
              if (chat.id !== removePayload.chatId) return chat;
              return {
                ...chat,
                participants: chat.participants.filter(p => p.id !== removePayload.userId),
                updatedAt: new Date().toISOString(),
              };
            }));

            // SECURITY (P0-5): Someone else was removed. Rotate our
            // SenderKey and broadcast the new SKDM to the remaining
            // participants so the removed user can no longer decrypt
            // future group messages (forward secrecy).
            await rotateAndBroadcastSenderKey(removePayload.chatId, 'member_removed');
          }
          void queryClient.invalidateQueries({ queryKey: queryKeys.chats.lists() });
          break;
        }


        case 'participant.role_update': {
          // Backend sends { chatId, userId, newRole } — NOT { role }
          const rolePayload = payload as {
            chatId: string;
            userId: string;
            newRole: string;
            issuerUserId?: string;
          };
          const issuerUserId = rolePayload.issuerUserId ?? event.issuer?.userId;
          setChats(prev => prev.map(chat => {
            if (chat.id !== rolePayload.chatId) return chat;
            const updatedParticipants = chat.participants.map(p => {
              if (p.id === rolePayload.userId) {
                return { ...p, role: rolePayload.newRole as UserRole };
              }
              // SECURITY (P0-6): On ownership transfer (newRole === 'OWNER'),
              // demote the previous owner (the command issuer) to ADMIN in
              // the local state. Without this, the UI would show two OWNERS
              // and the previous owner could keep issuing owner-only commands
              // client-side (the server enforces its own check, but we want
              // the local UI to reflect the demotion immediately).
              if (
                rolePayload.newRole === 'OWNER' &&
                issuerUserId &&
                p.id === issuerUserId &&
                p.id !== rolePayload.userId
              ) {
                return { ...p, role: 'ADMIN' as UserRole };
              }
              return p;
            });
            return {
              ...chat,
              participants: updatedParticipants,
              updatedAt: new Date().toISOString(),
            };
          }));
          void queryClient.invalidateQueries({ queryKey: queryKeys.chats.lists() });
          break;
        }
      }
    } catch (error) {
      console.error('[useGroupChat] Failed to handle participant command:', error);
    }
  }, [setChats, queryClient, currentUserId, activeChatRef, rotateAndBroadcastSenderKey]);

  // Subscribe to command_event for participant commands
  useEffect(() => {
    if (!ws || !commandBus) return;

    const unsubCommandEvent = ws.subscribe('command_event', (data) => {
      const event = data as Record<string, unknown>;
      const commandType = event.commandType as string | undefined;
      // Only handle participant.* commands. GV2 system events
      // (participant_invited / unbanned / left) are handled by
      // ws-command-event — including the chat-list invalidation.
      if (commandType?.startsWith('participant.')) {
        void handleParticipantCommand(event);
      }
    });

    return () => {
      unsubCommandEvent();
    };
  }, [ws, commandBus, handleParticipantCommand]);

  // Public methods for participant management
  //
  // SECURITY (P0-5): On the initiator side we also rotate the SenderKey
  // immediately after sending the command. The server-side event will
  // eventually trigger `handleParticipantCommand` for everyone (including
  // us), but that handler only rotates when someone *else* is the
  // subject of the command — so we rotate explicitly here on the
  // initiator side to cover the "I added/removed someone" case.
  const addParticipant = useCallback(async (chatId: string, userId: string, role: UserRole = 'MEMBER') => {
    if (!commandBus) throw new Error('CommandBus not available');
    const commandId = `cmd-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
    await commandBus.sendCommand(
      'participant.add',
      {
        commandId,
        chatId,
        userId,
        role,
      },
      { encrypt: false }
    );
    // Rotate + broadcast new SKDM to remaining participants.
    if (userId !== currentUserId) {
      await rotateAndBroadcastSenderKey(chatId, 'member_added');
    }
    // F8: the backend now emits `system.participant_joined` via
    // `broadcastSystemEvent` to all participants (including this
    // client). The system message is persisted on the receiving side
    // by `useChatWebSocket.handleCommandEvent` → no local annotation
    // needed here (the previous client-side `addSystemMessage` call
    // would have created a duplicate once the backend event arrives).
  }, [commandBus, currentUserId, rotateAndBroadcastSenderKey]);

  const removeParticipant = useCallback(async (chatId: string, userId: string) => {
    if (!commandBus) throw new Error('CommandBus not available');
    const commandId = `cmd-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
    await commandBus.sendCommand(
      'participant.remove',
      {
        commandId,
        chatId,
        userId,
      },
      { encrypt: false }
    );
    // Rotate + broadcast new SKDM to remaining participants.
    if (userId !== currentUserId) {
      await rotateAndBroadcastSenderKey(chatId, 'member_removed');
    }
    // F8: removed the local `addSystemMessage` annotation — the
    // backend doesn't currently emit a `system.participant_left`
    // event for `participant.remove` (only `participant.add` emits
    // `system.participant_joined`). If we add `system.participant_left`
    // emission in the future, the handler in `useChatWebSocket` will
    // take care of persisting it. For now, no system message is
    // shown for removals — consistent with WhatsApp's UX where
    // removals are silent (the participant just disappears from the
    // member list).
  }, [commandBus, currentUserId, rotateAndBroadcastSenderKey]);

  const updateParticipantRole = useCallback(async (chatId: string, userId: string, role: UserRole) => {
    if (!commandBus) throw new Error('CommandBus not available');
    const commandId = `cmd-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
    await commandBus.sendCommand(
      'participant.role_update',
      {
        commandId,
        chatId,
        userId,
        newRole: role,
      },
      { encrypt: false }
    );
  }, [commandBus]);


  return {
    handleGroupSync,
    handleGroupKeyUpdate,
    handleGroupMessage,
    addParticipant,
    removeParticipant,
    updateParticipantRole,
  };
}
