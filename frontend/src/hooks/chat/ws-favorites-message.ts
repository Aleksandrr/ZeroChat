/**
 * Favorites (saved messages) multi-device sync handler: local-echo
 * merge, decryption of own-device copies and chat-list updates.
 * Extracted from useChatWebSocket.ts (RULES.md §1.11); logic verbatim.
 */

import type { QueryClient } from '@tanstack/react-query';
import type React from 'react';

import type { SignalContextType } from '@/contexts/SignalContext';
import { t } from '@/i18n';
import { storeMessage } from '@/lib/messages/db';
import { base64ToUint8Array } from '@/lib/utils/buffer';
import { fileLogger } from '@/lib/utils/file-logger';
import { queryKeys } from '@/queries/keys';
import type { Attachment, Chat } from '@/types';

export interface FavoritesMessageDeps {
  user: { id: string; username: string } | null;
  signal: SignalContextType;
  queryClient: QueryClient;
  setChats: React.Dispatch<React.SetStateAction<Chat[]>>;
  /** Queue the message for retry once Signal becomes ready (U-tab guard). */
  queueFavoritesMessage: (msg: unknown) => void;
}

export async function processFavoritesMessage(
  data: unknown,
  deps: FavoritesMessageDeps,
): Promise<void> {
  const { user, signal, queryClient, setChats, queueFavoritesMessage } = deps;
  const msg = data as {
    messageId?: string;
    chatId?: string;
    senderId?: string;
    senderDeviceId?: number;
    content?: string;
    messageType?: number;
    timestamp?: number;
    replyTo?: string;
    isFavorites?: boolean;
    isSelfDelivery?: boolean;
    attachments?: {
      id: string;
      type: 'image' | 'video' | 'audio' | 'file';
      fileName?: string;
      size: number;
      mimeType: string;
      data: string;
      contentHash?: string;
    }[];
  };

  if (!user) {
    return;
  }

  if (!msg.messageId || !msg.chatId || !msg.senderId) {
    console.warn('[useChatWebSocket] Invalid favorites message structure:', msg);
    return;
  }

  // CRITICAL FIX: Check if Signal is initialized (wasm ready)
  if (!signal.isInitialized) {
    console.warn('[useChatWebSocket] Signal not initialized, queuing favorites message:', msg.messageId);
    queueFavoritesMessage(msg);
    return;
  }

 try {
   let decryptedContent: string;
   let extractedAttachments: Attachment[] | undefined;

   // If encrypted content is provided (from another device), decrypt it
   if (msg.messageType && (msg.messageType === 2 || msg.messageType === 3) && msg.senderDeviceId && msg.content) {
     try {
       const ciphertext = base64ToUint8Array(msg.content);
       const decryptStartTime = Date.now();
       decryptedContent = await signal.decrypt(
         msg.senderId,
         msg.senderDeviceId,
         ciphertext,
         msg.messageType
       );
       const decryptDuration = Date.now() - decryptStartTime;
       fileLogger.logDecryptionComplete(msg.messageId, `favorites-${msg.messageId}`, decryptedContent.length, decryptDuration);

       // Parse attachments from decrypted content if present (similar to handleIncomingMessage)
       try {
         const parsed = JSON.parse(decryptedContent);
         if (parsed.attachments && Array.isArray(parsed.attachments)) {
           extractedAttachments = (parsed.attachments as unknown[]).map((att): Attachment => {
             const a = att as {
               id: string;
               type: 'image' | 'video' | 'audio' | 'file';
               fileName?: string;
               size: number;
               mimeType: string;
               data: string;
               contentHash?: string;
             };
             return {
               id: a.id,
               type: a.type,
               fileName: a.fileName || 'unnamed',
               size: a.size,
               mimeType: a.mimeType,
               data: a.data,
               contentHash: a.contentHash || a.id,
             };
           });
            // Use text field if present
            if (typeof parsed === 'object' && parsed !== null && 'text' in parsed) {
              decryptedContent = (parsed as { text?: string }).text ?? '';
            } else {
              decryptedContent = '';
            }
           }
        } catch {
         // Not JSON, decryptedContent remains as is
       }
     } catch (decryptError) {
       console.warn('[useChatWebSocket] Failed to decrypt favorites message:', decryptError);
       // Fall back to error message
       decryptedContent = t('messages.favoritesDecryptFailed');
     }
   } else {
     // Plaintext message (should not happen for cross-device favorites)
     decryptedContent = msg.content || t('messages.emptyContent');
     // Check for attachments in payload directly (legacy)
     if (msg.attachments && Array.isArray(msg.attachments)) {
       extractedAttachments = msg.attachments.map(att => ({
         id: att.id,
         type: att.type,
         fileName: att.fileName || 'unnamed',
         size: att.size,
         mimeType: att.mimeType,
         data: att.data,
         contentHash: att.contentHash || att.id,
       }));
     }
   }

   // Determine message type based on attachments
   let messageTypeStr: 'TEXT' | 'IMAGE' | 'FILE' | 'AUDIO' | 'VIDEO' | 'SYSTEM' = 'TEXT';
   if (extractedAttachments && extractedAttachments.length > 0) {
     const attachmentType = extractedAttachments[0]!.type;
     if (attachmentType === 'image') messageTypeStr = 'IMAGE';
     else if (attachmentType === 'video') messageTypeStr = 'VIDEO';
     else if (attachmentType === 'audio') messageTypeStr = 'AUDIO';
     else if (attachmentType === 'file') messageTypeStr = 'FILE';
   }

   // Save to IndexedDB with attachments
   await storeMessage({
     id: msg.messageId!,
     chatId: msg.chatId!,
     senderId: msg.senderId!,
     senderDeviceId: msg.senderDeviceId || 0,
     content: decryptedContent,
     timestamp: msg.timestamp || Date.now(),
     createdAt: Date.now(),
     messageType: msg.messageType || 0,
     isOutgoing: msg.senderId === user.id,
     status: 'delivered',
     type: messageTypeStr,
     replyTo: msg.replyTo,
     attachments: extractedAttachments,
     isPinned: false,
     editedAt: 0,
   });

   // Update chats list in sidebar (similar to handleIncomingMessage)
   setChats(prev => {
     const chatExists = prev.some(c => c.id === msg.chatId);

     if (!chatExists) {
       // For favorites, create/update the chat entry
       const newChat: Chat = {
         id: msg.chatId!,
         type: 'favorites',
         isSystem: false,
         participants: [],
         lastMessage: {
           id: msg.messageId!,
           content: decryptedContent.slice(0, 50),
           senderId: msg.senderId!,
           type: messageTypeStr,
           attachments: extractedAttachments,
           createdAt: new Date(msg.timestamp || Date.now()).toISOString(),
         },
         unreadCount: 0, // Self-delivery, no unread
         createdAt: new Date(msg.timestamp || Date.now()).toISOString(),
         updatedAt: new Date(msg.timestamp || Date.now()).toISOString(),
       };
       return [newChat, ...prev];
     } else {
       return prev.map(chat => {
         if (chat.id !== msg.chatId) return chat;
         return {
           ...chat,
           lastMessage: {
             id: msg.messageId!,
             content: decryptedContent.slice(0, 50),
             senderId: msg.senderId!,
             type: messageTypeStr,
             attachments: extractedAttachments,
             createdAt: new Date(msg.timestamp || Date.now()).toISOString(),
           },
           updatedAt: new Date(msg.timestamp || Date.now()).toISOString(),
           unreadCount: 0, // Self-delivery, no unread
         };
       });
     }
   });

    // Invalidate queries to refresh UI
    void queryClient.invalidateQueries({
      queryKey: queryKeys.messages.chat(msg.chatId),
    });
    void queryClient.invalidateQueries({
      queryKey: queryKeys.chats.lists(),
    });
 } catch (error) {
   console.error('[useChatWebSocket] Failed to handle favorites message:', error);
 }
}
