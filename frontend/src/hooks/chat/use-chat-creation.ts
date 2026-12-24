/**
 * Chat creation flows: real chat creation via the backend (+ participant
 * caching + optimistic local state) and virtual «unsent draft» chats
 * materialized from contacts. Extracted from useChatMessages.ts
 * (RULES.md §1.11); logic preserved verbatim.
 */

import type React from 'react';
import { useCallback } from 'react';

import { chatService } from '@/services/chat';
import { userCacheService } from '@/services/user-cache';
import type { Chat, User } from '@/types';

export interface ChatCreationDeps {
  user: User | null | undefined;
  chats: Chat[];
  setChats: React.Dispatch<React.SetStateAction<Chat[]>>;
  setActiveChat: React.Dispatch<React.SetStateAction<Chat | null>>;
}

export function useChatCreation({ user, chats, setChats, setActiveChat }: ChatCreationDeps) {
   const createChat = useCallback(async (
     username: string
   ): Promise<Chat> => {
     try {
       // Check if chat with this user already exists
       const existingChat = chats.find(chat =>
         chat.type === 'private' &&
         chat.participants.some(p => p.username === username)
       );

       if (existingChat) {
         return existingChat;
       }

       const response = await chatService.createDirectChat(username);
       const newChat: Chat = {
         id: response.chatId,
         name: response.participants?.[0]?.username || username,
         type: 'private',
         participants: response.participants?.map((p) => ({
           id: p.userId,
           username: p.username,
           displayName: p.displayName,
           status: p.status,
           lastSeen: p.lastSeen,
           deviceId: (() => { const parsed = parseInt(String(p.deviceId), 10); return !isNaN(parsed) ? parsed : undefined; })(),
           needsSession: p.needsSession
         })) || [],
         createdAt: new Date().toISOString(),
         updatedAt: new Date().toISOString(),
       };

       setChats(prev => {
         if (prev.some(c => c.id === newChat.id)) {
           return prev;
         }
         return [newChat, ...prev];
       });

       // Cache participants for the new chat
       try {
         if (newChat.participants && newChat.participants.length > 0) {
           await userCacheService.cacheParticipants(newChat.id, newChat.participants as Parameters<typeof userCacheService.cacheParticipants>[1]);
         }
       } catch (error) {
         console.error('[useChatMessages] Failed to cache participants for new chat:', error);
       }

       return newChat;
     } catch (error) {
       console.error('[useChatMessages] Failed to create chat:', error);
       throw error;
     }
   }, [chats, setChats]);

    // Open a virtual chat with a contact (chat not yet created on server)
     const openVirtualChat = useCallback((contact: {
       id: string;
       username: string;
       displayName?: string | undefined;
       avatar?: string | undefined;
     }) => {
      if (!user) {
         console.warn('[useChatMessages] Cannot open virtual chat: user not available');
         return;
       }

       const currentUser = user as User; // Non-null assertion after check

       const virtualChat: Chat = {
         id: `virtual-${contact.id}`,
         type: 'private',
         participants: [
           {
             id: currentUser.id,
             username: currentUser.username,
             displayName: currentUser.displayName,
             avatar: currentUser.avatar,
             status: currentUser.status,
             lastSeen: currentUser.lastSeen,
             deviceId: currentUser.deviceId,
             needsSession: currentUser.needsSession,
           },
           {
             id: contact.id,
             username: contact.username,
             displayName: contact.displayName,
             avatar: contact.avatar,
             status: undefined,
             lastSeen: undefined,
             deviceId: undefined,
             needsSession: undefined,
           }
         ],
         createdAt: new Date().toISOString(),
         updatedAt: new Date().toISOString(),
         isVirtual: true,
       };

        setActiveChat(virtualChat);
     }, [user, setActiveChat]);

  // Helper to ensure session exists with a device
  return { createChat, openVirtualChat };
}
