/**
 * useChatWebSocket - Hook for managing WebSocket event handlers
 * Extracted from ChatContext.tsx
 */
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef } from 'react';

import type { SignalContextType } from '@/contexts/SignalContext';
import { establishedSessions } from '@/contexts/SignalContext';
import type { WebSocketContextType } from '@/contexts/WebSocketContext';
import { chatListCoordinator } from '@/lib/chat-coordinator';
import { getCommandBus } from '@/lib/command-bus';
import {
  deleteMessageRecord,
  getMessageRecordByOriginal,
  setUnreadCount,
  storeMessageRecord,
} from '@/lib/messages/db';
import { apiBundleToPreKeyBundle } from '@/lib/signal/utils/bundle-converter';
import { uint8ArrayToBase64 } from '@/lib/utils/buffer';
import { queryKeys } from '@/queries/keys';
import { chatService } from '@/services/chat';
import { useUnreadStore } from '@/stores';
import type { Chat, Message, User } from '@/types';
import type {
  GroupMessagePayload,
  InternalWSChatMessage,
  MessageRetryPayload,
  SessionSyncPayload,
} from '@/types/chat';

import { processCommandEvent } from './ws-command-event';
import { processFavoritesMessage } from './ws-favorites-message';
import { MESSAGE_RECORD_EXPIRY_DAYS } from './ws-handler-types';
import { processIncomingMessage } from './ws-incoming-message';
import { createProfileUpdateHandler } from './ws-profile-update';


  


 // ==================== Storage Keys ====================

interface UseChatWebSocketOptions {
  user: { id: string; username: string } | null;
  signal: SignalContextType;
  ws: WebSocketContextType;
  setChats: React.Dispatch<React.SetStateAction<Chat[]>>;
  activeChatRef: React.MutableRefObject<Chat | null>;
  onNewMessage?: ((message: Message) => void) | undefined;
  handleGroupMessage?: ((payload: GroupMessagePayload) => Promise<boolean>) | undefined;
  chats?: Chat[] | undefined; // For group message sender resolution
}

 export function useChatWebSocket({
  user,
  signal,
  ws,
  setChats,
  activeChatRef,
  onNewMessage,
  handleGroupMessage,
}: UseChatWebSocketOptions) {
  const queryClient = useQueryClient();
    const pendingDecryptRef = useRef<Map<string, InternalWSChatMessage>>(new Map());
    const decryptionFailuresRef = useRef<Map<string, number>>(new Map());
    const signalReadyRef = useRef<boolean>(signal.isInitialized);
    const messageQueueRef = useRef<InternalWSChatMessage[]>([]);
    const favoritesQueueRef = useRef<Parameters<typeof handleFavoritesMessage>[0][]>([]);
    const groupMessageQueueRef = useRef<GroupMessagePayload[]>([]);
    const isProcessingQueueRef = useRef<boolean>(false);
    const isProcessingFavoritesRef = useRef<boolean>(false);
    const isProcessingGroupRef = useRef<boolean>(false);

    // U8: markRead batching — instead of sending one WS message per incoming
    // chat message, coalesce them within a 300ms window into a single
    // sendMarkRead(chatId, [...messageIds]) call. Drastically reduces WS
    // traffic when many messages arrive in a burst (history sync, large
    // group, etc.) without affecting delivery semantics — the server still
    // receives every messageId, just in fewer packets.
    const markReadQueueRef = useRef<Map<string, Set<string>>>(new Map());
    const markReadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const MARK_READ_DEBOUNCE_MS = 300;

    const scheduleMarkRead = useCallback(
      (chatId: string, messageId: string): void => {
        let chatSet = markReadQueueRef.current.get(chatId);
        if (!chatSet) {
          chatSet = new Set<string>();
          markReadQueueRef.current.set(chatId, chatSet);
        }
        chatSet.add(messageId);

        if (markReadTimerRef.current) {
          clearTimeout(markReadTimerRef.current);
        }
        markReadTimerRef.current = setTimeout(() => {
          markReadTimerRef.current = null;
          if (!ws.isConnected) return;
          for (const [cid, msgIds] of markReadQueueRef.current) {
            if (msgIds.size > 0) {
              ws.sendMarkRead(cid, Array.from(msgIds));
              msgIds.clear();
            }
          }
        }, MARK_READ_DEBOUNCE_MS);
      },
      [ws],
    );

    // Handle incoming message
    const handleIncomingMessage = useCallback(async (msg: InternalWSChatMessage): Promise<void> => {
      await processIncomingMessage(msg, {
        user, signal, ws, setChats, activeChatRef, onNewMessage, queryClient, scheduleMarkRead,
        messageQueueRef, pendingDecryptRef, decryptionFailuresRef,
      });
    }, [user, signal, ws, activeChatRef, setChats, onNewMessage, queryClient, scheduleMarkRead, messageQueueRef, pendingDecryptRef, decryptionFailuresRef]);

   // Handle read events
   const handleReadEvent = useCallback((payload: { chatId: string }) => {
     // console.log("[handleReadEvent] chatId:", payload.chatId);
     void queryClient.invalidateQueries({
       queryKey: queryKeys.messages.chat(payload.chatId),
     });
   }, [queryClient]);

   // Handle read_ack
   const handleReadAck = useCallback(async (payload: { chatId: string; unreadCount?: number }) => {
     // console.log("[handleReadAck] chatId:", payload.chatId, "unreadCount:", payload.unreadCount);
     // console.log("[handleReadAck] Received payload:", payload);
     
     // Use unreadCount from backend (should be 0 after reading)
     const newUnreadCount = payload.unreadCount ?? 0;
     const applyReadAck = (prev: Chat[]): Chat[] =>
       prev.map(chat =>
         chat.id === payload.chatId ? { ...chat, unreadCount: newUnreadCount } : chat
       );
     // Three layers (context + query cache + coordinator) — see handleIncomingMessage
     setChats(applyReadAck);
     queryClient.setQueryData<Chat[]>(queryKeys.chats.lists(), (prev) =>
       prev ? applyReadAck(prev) : prev,
     );
     chatListCoordinator.patchChats(applyReadAck);
     // Also update Zustand store for unread counts
     useUnreadStore.getState().setUnreadCount(payload.chatId, newUnreadCount);
     await setUnreadCount(payload.chatId, newUnreadCount);
   }, [setChats, queryClient]);

  // Handle presence updates
  const handlePresence = useCallback((data: { userId: string; status: string; lastSeen?: string } | undefined | null) => {
    if (!data?.userId) {
      console.warn('[useChatWebSocket] Received invalid presence data:', data);
      return;
    }
    setChats(prev => {
      let hasChanges = false;
      const updatedChats = prev.map(chat => {
        const participantIndex = chat.participants.findIndex(p => p.id === data.userId);
        if (participantIndex === -1 || !chat.participants[participantIndex]) return chat;

        const participant = chat.participants[participantIndex];
        // Check if status or lastSeen actually changed
        if (participant.status === data.status && participant.lastSeen === data.lastSeen) {
          return chat;
        }

        hasChanges = true;
        const updatedParticipants = [...chat.participants];
        updatedParticipants[participantIndex] = {
          ...updatedParticipants[participantIndex],
          status: data.status,
          lastSeen: data.lastSeen,
        } as User;

        return { ...chat, participants: updatedParticipants };
      });
      
      return hasChanges ? updatedChats : prev;
    });
  }, [setChats]);

  // Handle profile updates (avatar system: live avatar/displayName/username).
  // Implementation lives in ws-profile-update.ts (RULES.md §1.11 split).
  const handleProfileUpdate = useMemo(
    () => createProfileUpdateHandler({ setChats, queryClient }),
    [setChats, queryClient],
  );

   // Handle session sync
   const handleSessionSync = useCallback(async (data: SessionSyncPayload) => {
     if (data.reason !== 'retry_request') return;

     // CRITICAL FIX: Check if Signal is initialized (wasm ready)
     if (!signal.isInitialized) {
       console.warn('[useChatWebSocket] Signal not initialized, dropping session sync request');
       return;
     }

      try {
       await signal.archiveSession(data.userId, data.deviceId);
       const bundle = await chatService.getPreKeyBundle(data.userId, String(data.deviceId));
       const preKeyBundle = apiBundleToPreKeyBundle({ ...bundle, identityKeyPub: bundle.identityKeyPub });

       await signal.processPreKeyBundle(data.userId, data.deviceId, preKeyBundle);
       establishedSessions.add(`${data.userId}.${data.deviceId}`);
     } catch (e) {
      console.warn('[useChatWebSocket] Failed to re-establish session:', e);
    }
  }, [signal]);

    // Handle message retry request
    const handleMessageRetry = useCallback(async (data: MessageRetryPayload) => {
      if (!user) return;

      // CRITICAL FIX: Check if Signal is initialized (wasm ready)
      if (!signal.isInitialized) {
        console.warn('[useChatWebSocket] Signal not initialized, dropping message retry request');
        return;
      }

      try {
       const record = await getMessageRecordByOriginal(data.originalMessageId, data.senderId, data.senderDeviceId);
       if (!record) {
         console.warn('[useChatWebSocket] MessageRecord not found for retry:', data.originalMessageId);
         return;
       }

       await signal.archiveSession(data.senderId, data.senderDeviceId);

       const bundle = await chatService.getPreKeyBundle(data.senderId, String(data.senderDeviceId));
       const preKeyBundle = apiBundleToPreKeyBundle({ ...bundle, identityKeyPub: bundle.identityKeyPub });

       await signal.processPreKeyBundle(data.senderId, data.senderDeviceId, preKeyBundle);
       establishedSessions.add(`${data.senderId}.${data.senderDeviceId}`);

       const encrypted = await signal.encrypt(data.senderId, data.senderDeviceId, record.plaintext);
       const encryptedBase64 = uint8ArrayToBase64(encrypted.body);

       void ws.sendMultiDeviceMessage(
         record.chatId,
         data.senderId,
         [{ deviceId: data.senderDeviceId, content: encryptedBase64, messageType: encrypted.type }],
         undefined
       );

       const recordId = `${data.originalMessageId}-${data.senderDeviceId}`;
       await deleteMessageRecord(recordId);

       const newRecordId = `${Date.now()}-${data.senderDeviceId}`;
       await storeMessageRecord({
         id: newRecordId,
         originalMessageId: data.originalMessageId,
         recipientId: data.senderId,
         recipientDeviceId: data.senderDeviceId,
         plaintext: record.plaintext,
         chatId: record.chatId,
         createdAt: Date.now(),
         expiresAt: Date.now() + MESSAGE_RECORD_EXPIRY_DAYS * 24 * 60 * 60 * 1000,
       });
     } catch (e) {
       console.warn('[useChatWebSocket] Failed to handle message_retry:', e);
     }
   }, [user, signal, ws]);

          // Handle command_event from Command Bus
      const handleCommandEvent = useCallback(async (data: Record<string, unknown>) => {
        await processCommandEvent(data, { user, signal, setChats, activeChatRef, queryClient });
    }, [queryClient, user, signal, setChats, activeChatRef]);

   // Handle favorites message (multi-device sync for saved messages)
   const handleFavoritesMessage = useCallback(async (data: unknown): Promise<void> => {
     await processFavoritesMessage(data, { user, signal, queryClient, setChats, queueFavoritesMessage: (m) => { favoritesQueueRef.current.push(m as Parameters<typeof handleFavoritesMessage>[0]); } });
  }, [user, signal, queryClient, setChats]);

    // Subscribe to WebSocket events
    useEffect(() => {
      if (!ws.isConnected) return;

      const unsubMessage = ws.onMessage(async (data: unknown) => {
        const msg = data as InternalWSChatMessage;
        if (msg.type === 'message' && msg.payload) {
          await handleIncomingMessage(msg);
        }
      });
      
      // Subscribe to pending_messages event
      const unsubPendingMessages = ws.subscribe('pending_messages', (_data) => {
        // pending_messages event received
      });

      const unsubFavoritesMessage = ws.subscribe('favorites_message', (data) => {
        void handleFavoritesMessage(data);
      });

      // Group message handler with queue support
      const unsubGroupMessage = ws.subscribe('group_message', (data) => {
        // Handle both direct mode (full WSMessage with payload) and worker mode (payload only)
        const envelope = data as { payload?: unknown };
        const payload = (envelope.payload ?? data) as GroupMessagePayload | null;

        if (!payload) {
          console.warn('[useChatWebSocket] group_message has no payload');
          return;
        }

        if (!signal.isInitialized) {
          groupMessageQueueRef.current.push(payload);
          return;
        }

        if (handleGroupMessage) {
          void handleGroupMessage(payload);
        } else {
          console.warn('[useChatWebSocket] handleGroupMessage is not provided');
        }
      });

      const unsubReadEvent = ws.onReadEvent(handleReadEvent);
      const unsubReadAck = ws.onReadAck(handleReadAck);
      const unsubPresence = ws.onPresence(handlePresence);
      const unsubProfileUpdate = ws.subscribe('profile_update', (data) => {
        handleProfileUpdate(data as Parameters<typeof handleProfileUpdate>[0]);
      });
      const unsubSessionSync = ws.onSessionSync(handleSessionSync);
       const unsubMessageRetry = ws.onMessageRetry(handleMessageRetry);
         const unsubCommandEvent = ws.subscribe('command_event', (data) => {
           void handleCommandEvent(data as Record<string, unknown>);
           // Forward to command bus for result-aware subscribers
           const commandBus = getCommandBus();
           void commandBus?.handleCommandEvent(data as Record<string, unknown>);
         });

      // Notify backend we're ready
      void ws.send('ready', {});

      return () => {
        unsubMessage();
        unsubFavoritesMessage();
        unsubGroupMessage();
        unsubReadEvent();
        unsubReadAck();
        unsubPresence();
        unsubProfileUpdate();
        unsubSessionSync();
        unsubMessageRetry();
        unsubCommandEvent();
        unsubPendingMessages();
      };
    }, [ws, ws.isConnected, handleIncomingMessage, handleFavoritesMessage, handleGroupMessage, handleReadEvent, handleReadAck, handlePresence, handleProfileUpdate, handleSessionSync, handleMessageRetry, handleCommandEvent, signal.isInitialized]);

    // Handle system chat update from verification code generation
    useEffect(() => {
      const handler = (event: Event) => {
        const custom = event as CustomEvent<{
          chatId: string;
          message: {
            id: string;
            chatId: string;
            senderId: string;
            senderUsername?: string;
            senderDeviceId: number;
            content: string;
            timestamp: number;
            messageType: number;
            isSystem: boolean;
          };
        }>;
        const { chatId, message } = custom.detail;
        
        // Construct InternalWSChatMessage
        const msg: InternalWSChatMessage = {
          type: 'message',
          payload: {
            chatId,
            content: message.content,
            senderId: message.senderId,
            senderUsername: message.senderUsername,
            senderDeviceId: String(message.senderDeviceId),
            timestamp: message.timestamp,
            messageId: message.id,
            messageType: message.messageType,
            isSystem: message.isSystem,
            isSelfDelivery: false,
          },
        };
        
        void handleIncomingMessage(msg);
      };
      
      window.addEventListener('system-chat-update', handler);
      return () => window.removeEventListener('system-chat-update', handler);
    }, [handleIncomingMessage]);

    // CRITICAL FIX: Process queued messages when Signal becomes ready
   useEffect(() => {
     signalReadyRef.current = signal.isInitialized;

      if (signal.isInitialized && messageQueueRef.current.length > 0 && !isProcessingQueueRef.current) {
        isProcessingQueueRef.current = true;
       const queue = [...messageQueueRef.current];
       messageQueueRef.current = [];

       // Process all queued messages sequentially
       void (async () => {
         for (const msg of queue) {
           try {
             await handleIncomingMessage(msg);
           } catch (error) {
             console.error('[useChatWebSocket] Failed to process queued message:', error);
           }
         }
         isProcessingQueueRef.current = false;
       })();
     }
   }, [signal.isInitialized, handleIncomingMessage]);

    // CRITICAL FIX: Process queued favorites messages when Signal becomes ready
    useEffect(() => {
      if (signal.isInitialized && favoritesQueueRef.current.length > 0 && !isProcessingFavoritesRef.current) {
        isProcessingFavoritesRef.current = true;
        const queue = [...favoritesQueueRef.current];
        favoritesQueueRef.current = [];

        // Process all queued favorites messages sequentially
        void (async () => {
          for (const msg of queue) {
            try {
              await handleFavoritesMessage(msg);
            } catch (error) {
              console.error('[useChatWebSocket] Failed to process queued favorites message:', error);
            }
          }
          isProcessingFavoritesRef.current = false;
        })();
      }
    }, [signal.isInitialized, handleFavoritesMessage]);

    // CRITICAL FIX: Process queued group messages when Signal becomes ready
    useEffect(() => {
      if (signal.isInitialized && groupMessageQueueRef.current.length > 0 && !isProcessingGroupRef.current) {
        isProcessingGroupRef.current = true;
        const queue = [...groupMessageQueueRef.current];
        groupMessageQueueRef.current = [];

        // Process all queued group messages sequentially
        void (async () => {
          for (const payload of queue) {
            try {
              if (handleGroupMessage) {
                await handleGroupMessage(payload);
              } else {
                console.warn('[useChatWebSocket] handleGroupMessage is not provided, skipping queued message');
              }
            } catch (error) {
              console.error('[useChatWebSocket] Failed to process queued group message:', error, 'messageId:', payload.messageId);
            }
          }
          isProcessingGroupRef.current = false;
        })();
      }
    }, [signal.isInitialized, handleGroupMessage]);

   return {
     pendingDecryptRef,
     decryptionFailuresRef,
   };
}