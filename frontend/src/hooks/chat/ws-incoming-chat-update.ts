/**
 * Chat-list updater for an incoming decrypted message: creates the chat
 * on first sight (private vs system, with localStorage persistence for
 * the system chat) or patches lastMessage/unreadCount in place.
 * Extracted from ws-incoming-message.ts (RULES.md §1.11); logic verbatim.
 */

import type { Chat, Message } from '@/types';

import { SYSTEM_CHAT_ID_KEY, SYSTEM_CHAT_STORAGE_KEY } from './ws-handler-types';

export interface ChatUpdateParams {
  chatId: string;
  senderId: string;
  senderDeviceId: string;
  displayName: string;
  user: { id: string; username: string } | null;
  isSystemMessage: boolean;
  messageId: string;
  decryptedContent: string;
  messageTypeStr: Message['type'];
  storageAttachments: Message['attachments'];
  newUnreadCount: number;
  timestamp: number | undefined;
}

export function buildIncomingChatUpdater(params: ChatUpdateParams): (prev: Chat[]) => Chat[] {
  const {
    chatId, senderId, senderDeviceId, displayName, user, isSystemMessage,
    messageId, decryptedContent, messageTypeStr, storageAttachments,
    newUnreadCount, timestamp,
  } = params;

  const applyIncomingMessage = (prev: Chat[]): Chat[] => {
    const chatExists = prev.some(c => c.id === chatId);

    if (!chatExists) {
      const parsedDeviceId = parseInt(senderDeviceId, 10);
      const newChat: Chat = {
        id: chatId,
        type: isSystemMessage ? 'system' : 'private',
        isSystem: isSystemMessage,
        participants: isSystemMessage ? [] : [
          {
            id: senderId,
            username: displayName,
            displayName: displayName,
            deviceId: !isNaN(parsedDeviceId) ? parsedDeviceId : undefined
          },
          {
            id: user?.id || '',
            username: user?.username || '',
            displayName: user?.username || ''
          },
        ],
        lastMessage: {
          id: messageId,
          content: decryptedContent.slice(0, 50),
          senderId,
          type: messageTypeStr,
          attachments: storageAttachments,
          createdAt: new Date(timestamp || Date.now()).toISOString(),
        },
        unreadCount: newUnreadCount,  // Use value from backend
        createdAt: new Date(timestamp || Date.now()).toISOString(),
        updatedAt: new Date(timestamp || Date.now()).toISOString(),
      };

        // Save system chat to localStorage for persistence across page reloads
        if (isSystemMessage) {
          try {
            localStorage.setItem(SYSTEM_CHAT_STORAGE_KEY, JSON.stringify(newChat));
            // Also ensure system-chat-id is set (may already be from above)
            localStorage.setItem(SYSTEM_CHAT_ID_KEY, chatId);
          } catch (e) {
            console.error('[useChatWebSocket] Failed to save system chat to localStorage:', e);
          }
        }

        return [newChat, ...prev];
    } else {
      return prev.map(chat => {
        if (chat.id !== chatId) return chat;

        const updatedChat: Chat = {
          ...chat,
          lastMessage: {
            id: messageId,
            content: decryptedContent.slice(0, 50),
            senderId,
            type: messageTypeStr,
            attachments: storageAttachments,
            createdAt: new Date(timestamp || Date.now()).toISOString(),
          },
          updatedAt: new Date(timestamp || Date.now()).toISOString(),
          unreadCount: newUnreadCount,
        };

        // Save updated system chat to localStorage
        if (isSystemMessage) {
          try {
            localStorage.setItem(SYSTEM_CHAT_STORAGE_KEY, JSON.stringify(updatedChat));
            localStorage.setItem(SYSTEM_CHAT_ID_KEY, chatId);
          } catch (e) {
            console.error('[useChatWebSocket] Failed to save system chat to localStorage:', e);
          }
        }

        return updatedChat;
      });
    }
  };
  return applyIncomingMessage;
}
