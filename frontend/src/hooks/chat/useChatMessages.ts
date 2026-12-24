/**
 * useChatMessages - Hook for managing chat messages and operations
 * Extracted from ChatContext.tsx
 */
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';

import { useAuth } from '@/contexts/AuthContext';
import type { SignalContextType } from '@/contexts/SignalContext';
import { useSignal } from '@/contexts/SignalContext';
import type { WebSocketContextType } from '@/contexts/WebSocketContext';
import { useWebSocketContext } from '@/contexts/WebSocketContext';
import { chatListCoordinator } from '@/lib/chat-coordinator';
import type { ContactRecord } from '@/lib/messages/db';
import {
  deleteReaction,
  getChatMetadata,
  getLastMessagesForChats,
  initMessagesDB,
  storeReaction,
} from '@/lib/messages/db';
import { apiBundleToPreKeyBundle } from '@/lib/signal/utils/bundle-converter';
import { queryKeys } from '@/queries/keys';
import { chatService } from '@/services/chat';
import { contactsService } from '@/services/contacts';
import { userCacheService } from '@/services/user-cache';
import type { Chat } from '@/types';

import { cancelScheduledMessage, scheduleChatMessage } from './chat-schedule-message';
import { sendChatMessage } from './chat-send-message';
import { useChatCommands } from './use-chat-commands';
import { useChatCreation } from './use-chat-creation';
import { useFolderCommands } from './use-folder-commands';

interface UseChatMessagesReturn {
  chats: Chat[];
  setChats: React.Dispatch<React.SetStateAction<Chat[]>>;
  activeChat: Chat | null;
  setActiveChat: React.Dispatch<React.SetStateAction<Chat | null>>;
  chatsLoading: boolean;
  loadChats: (forceRefresh?: boolean) => Promise<void>;
  createChat: (username: string) => Promise<Chat>;
  sendMessage: (content: string, activeChat: Chat | null, replyTo?: string, metadata?: Record<string, unknown>) => Promise<void>;
  // Scheduled (delayed) messages
  scheduleMessage: (content: string, chat: Chat, sendAt: number, replyTo?: string, metadata?: Record<string, unknown>) => Promise<{ messageId: string; sendAt: number }>;
  cancelScheduledMessage: (chatId: string, messageId: string) => Promise<void>;
  updateChat: (chatId: string, updates: Partial<Chat>) => void;
  // Chat management commands
  muteChat: (chatId: string, mutedUntil?: number | null) => Promise<void>;
  unmuteChat: (chatId: string) => Promise<void>;
  archiveChat: (chatId: string) => Promise<void>;
  unarchiveChat: (chatId: string) => Promise<void>;
  pinChat: (chatId: string) => Promise<void>;
  unpinChat: (chatId: string) => Promise<void>;
  leaveChat: (chatId: string) => Promise<void>;
  deleteChat: (chatId: string, deleteMessages?: boolean) => Promise<void>;
  // Message commands
  deleteMessage: (messageId: string, chatId: string, deleteForEveryone: boolean) => Promise<void>;
  editMessage: (messageId: string, chatId: string, content: string) => Promise<void>;
  pinMessage: (messageId: string, chatId: string) => Promise<void>;
  unpinMessage: (messageId: string, chatId: string) => Promise<void>;
  reactToMessage: (messageId: string, chatId: string, emoji: string, add: boolean) => Promise<void>;
  // System commands
  clearChat: (chatId: string) => Promise<void>;
  // exportChat / reportMessage removed (directive 2026-09-24, #62):
  // export is client-side (lib/export), reports have no inbox.
  // Folder commands
  createFolder: (name: string, color?: string, order?: number) => Promise<string>;
  updateFolder: (folderId: string, updates: { name?: string; color?: string; order?: number }) => Promise<void>;
  deleteFolder: (folderId: string, moveChatsTo?: string | null) => Promise<void>;
  addChatToFolder: (folderId: string, chatId: string) => Promise<void>;
  removeChatFromFolder: (folderId: string, chatId: string) => Promise<void>;
  reorderFolder: (folderId: string, newOrder: number) => Promise<void>;
  // Virtual chat support
  openVirtualChat: (contact: { id: string; username: string; displayName?: string | undefined; avatar?: string | undefined }) => void;
}

// Internal hook that requires context parameters
function useChatMessagesInternal({ user, signal, ws }: {
  user: { id: string; username: string } | null;
  signal: SignalContextType;
  ws: WebSocketContextType;
}): UseChatMessagesReturn {
  const queryClient = useQueryClient();
  const [chats, setChats] = useState<Chat[]>([]);
  const [activeChat, setActiveChat] = useState<Chat | null>(null);
  const [chatsLoading, setChatsLoading] = useState(false);
  const [messagesDbReady, setMessagesDbReady] = useState(false);
  const messagesDbReadyRef = useRef(false);

  const chatsLoadedRef = useRef(false);
  const loadChatsRef = useRef<(() => Promise<void>) | null>(null);

  // Get commandBus from ws context
  const commandBus = ws.commandBus;

   // Initialize messages DB
   useEffect(() => {
     let mounted = true;

     initMessagesDB()
       .then(async () => {
         if (mounted) {
           messagesDbReadyRef.current = true;
           setMessagesDbReady(true);
           
           // Clear stale user cache entries ONCE on app startup (not on every chat load)
           // This is moved to a separate initialization hook or done only once per app session
         }
       })
       .catch(console.error);

     return () => {
       mounted = false;
     };
   }, []);

  // Reset loaded flag when user logs out
  useEffect(() => {
    if (!user) {
      chatsLoadedRef.current = false;
      setChats([]);
      setActiveChat(null);
    }
  }, [user]);

   // Load chats from API
   const loadChats = useCallback(async (forceRefresh = false) => {
     if (!user) return;

     // Skip if already loaded and not forcing refresh
     if (chatsLoadedRef.current && !forceRefresh) {
       return;
     }
       
     // Reset the flag when force refreshing to ensure fresh data
     if (forceRefresh) {
       chatsLoadedRef.current = false;
     }

     try {
       setChatsLoading(true);
       // Use coordinator to avoid duplicate fetches across tabs
       const data = await chatListCoordinator.getChats(forceRefresh);

      // ==================== System Chat Persistence ====================
      // Ensure system chat is present after page reload (if it exists in localStorage)
      const SYSTEM_CHAT_STORAGE_KEY = 'system-chat';
      const SYSTEM_CHAT_ID_KEY = 'system-chat-id';
      const systemChatId = localStorage.getItem(SYSTEM_CHAT_ID_KEY);
      const savedSystemChat = localStorage.getItem(SYSTEM_CHAT_STORAGE_KEY);
      if (systemChatId && savedSystemChat && data && !data.some(c => c.id === systemChatId)) {
        try {
          const systemChat = JSON.parse(savedSystemChat) as Chat;
           // Get the actual unread count from IndexedDB metadata (persisted)
           try {
             const metadata = await getChatMetadata(systemChatId);
             if (metadata) {
               systemChat.unreadCount = metadata.unreadCount;
             } else {
               systemChat.unreadCount = 0;
             }
           } catch (e) {
             console.error('[useChatMessages] Failed to get system chat metadata:', e);
             systemChat.unreadCount = 0;
           }
           data.unshift(systemChat);
        } catch (e) {
          console.error('[useChatMessages] Failed to parse system chat from localStorage:', e);
        }
      }
      // ================================================================

       // Get all local contacts to apply displayName overrides
       let contactsMap = new Map<string, ContactRecord>();
       if (messagesDbReadyRef.current) {
         const allContacts = await contactsService.getAllContacts();
         contactsMap = new Map(allContacts.map(c => [c.id, c]));
       }

       // Get last messages and unread counts from IndexedDB for preview
       let chatsToSet: Chat[];
       if (data && data.length > 0 && messagesDbReadyRef.current) {
          const chatIds = data.map(c => c.id);
          const lastMessagesMap = await getLastMessagesForChats(chatIds);
   
            chatsToSet = data.map(chat => {
             const localLastMsg = lastMessagesMap.get(chat.id);
             
             const updates: Partial<Chat> = {};
            
            if (localLastMsg) {
              updates.lastMessage = {
                id: localLastMsg.id,
                content: localLastMsg.content,
                senderId: localLastMsg.senderId,
                createdAt: new Date(localLastMsg.timestamp).toISOString(),
                type: localLastMsg.type as 'TEXT' | 'IMAGE' | 'FILE' | 'AUDIO' | 'VIDEO' | 'SYSTEM' | undefined,
                attachments: localLastMsg.attachments,
              };
            }

             // Apply local contact displayName overrides for participants
             const enhancedParticipants = chat.participants.map(p => {
               const localContact = contactsMap.get(p.id);
               if (localContact && localContact.displayName) {
                 return { ...p, displayName: localContact.displayName };
               }
               return p;
             });
             updates.participants = enhancedParticipants;
           
           // Always use the backend's unread count instead of local metadata
           // This ensures consistency across devices
           const updatedChat = {
             ...chat,
             ...updates,
             unreadCount: chat.unreadCount, // Always trust backend
           };
           return updatedChat;
         });
       } else {
         chatsToSet = (data || []).map(chat => ({
           ...chat,
           participants: chat.participants.map(p => {
             const localContact = contactsMap.get(p.id);
             if (localContact && localContact.displayName) {
               return { ...p, displayName: localContact.displayName };
             }
             return p;
           }),
         }));
       }

       // Cache participants for all chats (automatic user cache population)
       if (chatsToSet.length > 0) {
         try {
           for (const chat of chatsToSet) {
             if (chat.participants && chat.participants.length > 0) {
               await userCacheService.cacheParticipants(chat.id, chat.participants as Parameters<typeof userCacheService.cacheParticipants>[1]);
             }
           }
         } catch (error) {
           console.error('[useChatMessages] Failed to cache chat participants:', error);
         }
       }

       setChats(chatsToSet);

       // Update activeChat with fresh data if it exists in the new list
       if (activeChat) {
         const updatedActiveChat = chatsToSet.find(c => c.id === activeChat.id);
         if (updatedActiveChat) {
           setActiveChat(updatedActiveChat);
         }
       }

      chatsLoadedRef.current = true;
    } catch (error) {
      console.error('[useChatMessages] Failed to load chats:', error);
      chatsLoadedRef.current = true;
    } finally {
      setChatsLoading(false);
    }
  }, [user, activeChat]);

  // Store loadChats in ref for external use
  useEffect(() => {
    loadChatsRef.current = loadChats;
  }, [loadChats]);

  // Load chats on mount and when user/db readiness changes
  useEffect(() => {
    if (user && messagesDbReady && !chatsLoadedRef.current && !chatsLoading) {
      void loadChatsRef.current?.();
    }
  }, [user, messagesDbReady, chatsLoading]);

    // Global handler for incoming reaction commands from other devices/users
    useEffect(() => {
      if (!commandBus || !user) return;

      const unsubscribe = commandBus.subscribeToCommandEvents(async (event) => {
        if (event.type !== 'event') return;

        const eventPayload = event.payload as {
          commandType: string;
          payload: Record<string, unknown>;
          issuer?: { userId?: string; deviceId?: string };
        };
        const { commandType, payload } = eventPayload;

        // Handle message reactions
        if (commandType === 'message.react' || commandType === 'message.unreact') {
          const { messageId, emoji, chatId } = payload as {
            messageId: string;
            emoji: string;
            chatId: string;
          };
          const issuer = eventPayload.issuer;
          const reactorUserId = issuer?.userId || user.id;

          try {
            if (commandType === 'message.react') {
              await storeReaction(messageId, reactorUserId, emoji);
            } else {
              await deleteReaction(messageId, reactorUserId, emoji);
            }
            // Invalidate messages query to refresh UI
            void queryClient.invalidateQueries({ queryKey: queryKeys.messages.chat(chatId) });
          } catch (error) {
            console.error(`[useChatMessages] Failed to ${commandType === 'message.react' ? 'store' : 'delete'} incoming reaction:`, error);
          }
        }
      });

      return unsubscribe;
    }, [commandBus, user, queryClient]);

   // Create a new direct chat or return existing one
  const { createChat, openVirtualChat } = useChatCreation({ user, chats, setChats, setActiveChat });


  const ensureSession = useCallback(async (targetUserId: string, deviceId: number): Promise<void> => {
    const sessionExists = await signal.hasSession(targetUserId, deviceId);
    if (sessionExists) return;

    const bundle = await chatService.getPreKeyBundle(targetUserId, deviceId.toString());
    const preKeyBundle = apiBundleToPreKeyBundle({ ...bundle, identityKeyPub: bundle.identityKeyPub });

    await signal.processPreKeyBundle(targetUserId, deviceId, preKeyBundle);
  }, [signal]);

  // Send a message (private or group)
  const sendMessage = useCallback(async (
    content: string,
    targetChat: Chat | null,
    replyTo?: string,
    metadata?: Record<string, unknown>
  ): Promise<void> => {
    if (!user) throw new Error('User not authenticated');
    if (!ws.isConnected) throw new Error('WebSocket not connected');
    await sendChatMessage(content, targetChat, replyTo, metadata, {
      user,
      ws,
      signal,
      ensureSession,
      queryClient,
      createChat,
      activeChat,
      setChats,
      setActiveChat,
    });
  }, [user, ws, signal, ensureSession, queryClient, createChat, activeChat, setChats, setActiveChat]);

  // Schedule a delayed message (private or group) — pre-encrypted
  // envelope + sendAt via the command bus (feature: delayed messages).
  const scheduleMessage = useCallback(async (
    content: string,
    chat: Chat,
    sendAt: number,
    replyTo?: string,
    metadata?: Record<string, unknown>,
  ) => {
    if (!user) throw new Error('User not authenticated');
    return scheduleChatMessage(content, chat, sendAt, replyTo, metadata, {
      user,
      commandBus,
      signal,
      ensureSession,
      queryClient,
    });
  }, [user, commandBus, signal, ensureSession, queryClient]);

  // Cancel a pending scheduled message (author's own only).
  const cancelScheduled = useCallback(async (chatId: string, messageId: string) => {
    if (!user) throw new Error('User not authenticated');
    await cancelScheduledMessage(chatId, messageId, { commandBus, queryClient });
  }, [user, commandBus, queryClient]);

  // Update chat
  const updateChat = useCallback((chatId: string, updates: Partial<Chat>) => {
    setChats(prev => prev.map(chat =>
      chat.id === chatId ? { ...chat, ...updates } : chat
    ));
  }, []);

  // Chat + message command-bus methods (mute/archive/pin/leave/delete/edit/pin/react/clear)
  const {
    muteChat,
    unmuteChat,
    archiveChat,
    unarchiveChat,
    pinChat,
    unpinChat,
    leaveChat,
    deleteChat,
    deleteMessage,
    editMessage,
    pinMessage,
    unpinMessage,
    reactToMessage,
    clearChat,
  } = useChatCommands({ commandBus, user, chats, activeChat, setChats, setActiveChat });


  // ============ Folder Commands ============
  const {
    createFolder,
    updateFolder,
    deleteFolder,
    addChatToFolder,
    removeChatFromFolder,
    reorderFolder,
  } = useFolderCommands({ commandBus });


   return {
      chats,
      setChats,
      activeChat,
      setActiveChat,
      chatsLoading,
      loadChats,
      createChat,
      sendMessage,
      scheduleMessage,
      cancelScheduledMessage: cancelScheduled,
      updateChat,
      muteChat,
      unmuteChat,
      archiveChat,
      unarchiveChat,
      pinChat,
      unpinChat,
      leaveChat,
      deleteChat,
      deleteMessage,
      editMessage,
      pinMessage,
      unpinMessage,
      reactToMessage,
      clearChat,
      // Folder commands
      createFolder,
      updateFolder,
      deleteFolder,
      addChatToFolder,
      removeChatFromFolder,
      reorderFolder,
      // Virtual chat support
      openVirtualChat,
    };
}

// Public hook that automatically gets contexts
export function useChatMessages(): UseChatMessagesReturn {
  const { user } = useAuth();
  const signal = useSignal();
  const ws = useWebSocketContext();
  if (!ws) {
    throw new Error('WebSocketContext not available');
  }
  return useChatMessagesInternal({ user, signal, ws });
}