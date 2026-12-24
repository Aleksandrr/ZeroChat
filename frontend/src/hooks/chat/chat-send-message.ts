/**
 * Outgoing text-message send flow: virtual-chat materialization, group
 * SenderKey path (SKDM + IndexedDB echo) and private multi-device
 * fan-out with retry MessageRecords. Extracted from useChatMessages.ts
 * (RULES.md §1.11); logic preserved verbatim.
 */

import type { QueryClient } from '@tanstack/react-query';
import type React from 'react';

import { toast } from '@/components/ui/toast';
import type { SignalContextType } from '@/contexts/SignalContext';
import type { WebSocketContextType } from '@/contexts/WebSocketContext';
import { t } from '@/i18n';
import { storeMessage, storeMessageRecord, updateMessageStatus } from '@/lib/messages/db';
import { getCurrentDeviceId } from '@/lib/signal';
import { uint8ArrayToBase64 } from '@/lib/utils/buffer';
import { queryKeys } from '@/queries/keys';
import { chatService } from '@/services/chat';
import { userCacheService } from '@/services/user-cache';
import type { Chat, User } from '@/types';

// Message record expiry for retry mechanism (7 days)
const MESSAGE_RECORD_EXPIRY_DAYS = 7;

export interface SendMessageDeps {
  user: User;
  ws: WebSocketContextType;
  signal: SignalContextType;
  ensureSession: (targetUserId: string, deviceId: number) => Promise<void>;
  queryClient: QueryClient;
  createChat: (username: string) => Promise<Chat>;
  activeChat: Chat | null;
  setChats: React.Dispatch<React.SetStateAction<Chat[]>>;
  setActiveChat: React.Dispatch<React.SetStateAction<Chat | null>>;
}

export async function sendChatMessage(
  content: string,
  targetChat: Chat | null,
  replyTo: string | undefined,
  metadata: Record<string, unknown> | undefined,
  deps: SendMessageDeps,
): Promise<void> {
  const { user, ws, signal, ensureSession, queryClient, createChat, activeChat, setChats, setActiveChat } = deps;
if (!user) throw new Error('User not authenticated');
if (!ws.isConnected) throw new Error('WebSocket not connected');

const currentDeviceId = getCurrentDeviceId();

if (!targetChat) throw new Error('Chat not found');
let chat = targetChat;

// Handle virtual chat - create real chat on server first.
// The backend does NOT accept an initialMessage on POST /chats, so we
// create the chat and then fall through to the encrypted WS send path
// to actually deliver the first message. The previous implementation
// returned early after storeMessage(), which meant the recipient NEVER
// received the first message of a virtual chat.
if (chat.isVirtual) {
  try {
    const contact = chat.participants.find(p => p.id !== user.id);
    if (!contact) {
      throw new Error('No contact found for virtual chat');
    }
    // 1. Create real chat (no initialMessage — backend doesn't support it).
    const newRealChat = await createChat(contact.username);
    try {
      await userCacheService.cacheParticipants(newRealChat.id, newRealChat.participants as Parameters<typeof userCacheService.cacheParticipants>[1]);
    } catch (error) {
      console.error('[useChatMessages] Failed to cache participants:', error);
    }
    // 2. Replace virtual chat in local state (if it was added to chats array).
    setChats(prev => prev.map(c =>
      c.id === chat.id ? { ...newRealChat, isVirtual: false } : c
    ));
    // 3. Update activeChat if it points to the virtual chat.
    if (activeChat?.id === chat.id) {
      setActiveChat({ ...newRealChat, isVirtual: false });
    }
    // 4. Replace local chat variable for fall-through to encryption path.
    chat = { ...newRealChat, isVirtual: false };
    // Do NOT return — fall through to encryption + ws.sendMultiDeviceMessage
  } catch (error) {
    console.error('[useChatMessages] Failed to create chat from virtual:', error);
    throw error;
  }
}

// Handle GROUP CHAT messages
if (chat.type === 'group') {
 let groupMessageId: string | undefined;
 try {
   // Initialize Sender Key and get the distribution message (SKDM)
    const skdm = await signal.initializeSenderKey(chat.id);
    const skdmBase64 = uint8ArrayToBase64(skdm);

    const encrypted = await signal.encryptGroupMessage(chat.id, content);
    const encryptedBase64 = uint8ArrayToBase64(encrypted.body);

   groupMessageId = await ws.sendGroupMessage(
     chat.id,
     user.id,
     String(currentDeviceId),
     encryptedBase64,
     undefined, // messageId
     undefined, // senderKeyId
     replyTo, // replyTo
     undefined, // attachments
     skdmBase64, // senderKeyDistribution - SKDM to share with other members
     metadata // metadata
   );
   const messageId = groupMessageId;

    await storeMessage({
      id: messageId,
      chatId: chat.id,
      senderId: user.id,
      senderUsername: user.username,
      senderDeviceId: currentDeviceId,
      content,
      timestamp: Date.now(),
      createdAt: Date.now(),
      messageType: encrypted.type,
      isOutgoing: true,
      status: 'sent',
      type: 'TEXT',
      isPinned: false,
      editedAt: 0,
      replyTo,
      replyToOriginalSenderId: (metadata?.replyTo as { originalSenderId?: string } | undefined)?.originalSenderId,
      metadata, // Include forwarded metadata
    });

   void queryClient.invalidateQueries({
     queryKey: queryKeys.messages.chat(chat.id),
   });

   setChats(prev => prev.map(c => {
     if (c.id === chat.id) {
       return {
         ...c,
         lastMessage: {
           id: messageId,
           content,
           senderId: user.id,
           chatId: chat.id,
           createdAt: new Date().toISOString(),
           timestamp: new Date().toISOString(),
           type: 'TEXT',
         },
         updatedAt: new Date().toISOString(),
       };
     }
     return c;
   }));

 } catch (err) {
   console.error('[useChatMessages] Failed to send group message:', err);
   if (groupMessageId) {
     try {
       await updateMessageStatus(groupMessageId, 'failed');
       void queryClient.invalidateQueries({ queryKey: queryKeys.messages.chat(chat.id) });
     } catch { /* best-effort */ }
   }
   toast.error(t('messages.sendFailed'), t('messages.sendFailedHint'));
   throw err;
 }
 // U10: post-send prekey check — each outgoing message consumes
 // one of our one-time prekeys on the recipient's bundle fetch,
 // so a busy conversation can drain the pool faster than the
 // hourly check would notice. Dispatch the event; the
 // `usePrekeyManager` hook (in SignalProvider's tree) picks it
 // up and runs `checkAndReplenish` async. Best-effort — if the
 // manager isn't mounted yet, the event silently no-ops.
 window.dispatchEvent(new Event('zerochat:prekey-check'));
 return;
}

// Handle PRIVATE CHAT messages
const recipient = chat.participants.find(p => p.id !== user.id) || chat.participants[0];
if (!recipient) {
 throw new Error('Recipient not found');
}

try {
 const recipientDevices = await chatService.getRecipientDevices(recipient.id);
 if (recipientDevices.length === 0) {
   throw new Error(`Recipient ${recipient.username} has no registered devices.`);
 }

 const senderDevices = await chatService.getRecipientDevices(user.id);
 const otherSenderDevices = senderDevices.filter(d => d.deviceId !== currentDeviceId);

 // Establish sessions with all recipient devices
 for (const device of recipientDevices) {
   await ensureSession(recipient.id, device.deviceId);
 }

 // Establish sessions with sender's other devices (self-delivery)
 for (const device of otherSenderDevices) {
   await ensureSession(user.id, device.deviceId);
 }

 // Encrypt for each recipient device SEQUENTIALLY
 const recipientMessages: { deviceId: number; content: string; messageType: number }[] = [];
 for (const device of recipientDevices) {
   const encrypted = await signal.encrypt(recipient.id, device.deviceId, content);
   const encryptedBase64 = uint8ArrayToBase64(encrypted.body);
   recipientMessages.push({
     deviceId: device.deviceId,
     content: encryptedBase64,
     messageType: encrypted.type,
   });
 }

 // Encrypt for sender's other devices (self-delivery) SEQUENTIALLY
 let senderMessages: { deviceId: number; content: string; messageType: number }[] | undefined;
 if (otherSenderDevices.length > 0) {
   senderMessages = [];
   for (const device of otherSenderDevices) {
     const encrypted = await signal.encrypt(user.id, device.deviceId, content);
     const encryptedBase64 = uint8ArrayToBase64(encrypted.body);
     senderMessages.push({
       deviceId: device.deviceId,
       content: encryptedBase64,
       messageType: encrypted.type,
     });
   }
 }

 const messageId = await ws.sendMultiDeviceMessage(
   chat.id,
   recipient.id,
   recipientMessages,
   senderMessages,
   undefined, // attachments
   replyTo, // replyTo
   metadata // metadata
 );

 // Save MessageRecords for retry mechanism
 const now = Date.now();
 for (const { deviceId } of recipientMessages) {
   const recordId = `${messageId}-${deviceId}`;
   storeMessageRecord({
     id: recordId,
     originalMessageId: messageId,
     recipientId: recipient.id,
     recipientDeviceId: deviceId,
     plaintext: content,
     chatId: chat.id,
     createdAt: now,
     expiresAt: now + MESSAGE_RECORD_EXPIRY_DAYS * 24 * 60 * 60 * 1000,
   }).catch(err => console.warn('[useChatMessages] Failed to store MessageRecord:', err));
 }

  // Save sent message to IndexedDB
  await storeMessage({
    id: messageId,
    chatId: chat.id,
    senderId: user.id,
    senderUsername: user.username,
    senderDeviceId: currentDeviceId,
    content,
    timestamp: Date.now(),
    createdAt: Date.now(),
    messageType: recipientMessages[0]?.messageType || 2,
    isOutgoing: true,
    status: 'sent',
    type: 'TEXT',
    isPinned: false,
    editedAt: 0,
    replyTo,
    replyToOriginalSenderId: (metadata?.replyTo as { originalSenderId?: string } | undefined)?.originalSenderId,
    metadata, // Include forwarded metadata
    });

   void queryClient.invalidateQueries({
     queryKey: queryKeys.messages.chat(chat.id),
   });

   // Invalidate chats cache to refresh sidebar
   // Обновить lastMessage в списке чатов для отображения в сайдбаре
   setChats(prev => prev.map(c => {
     if (c.id === chat.id) {
       return {
         ...c,
         lastMessage: {
           id: messageId,
           content,
           senderId: user.id,
           chatId: chat.id,
           createdAt: new Date().toISOString(),
           timestamp: new Date().toISOString(),
           type: 'TEXT',
         },
         updatedAt: new Date().toISOString(),
       };
     }
     return c;
   }));

void queryClient.invalidateQueries({
  queryKey: queryKeys.chats.lists(),
});

// U10: post-send prekey check (same rationale as group branch).
window.dispatchEvent(new Event('zerochat:prekey-check'));

} catch (error) {
console.error('[useChatMessages] Failed to send encrypted message:', error);
toast.error(t('messages.sendFailed'), t('messages.sendFailedHint'));
throw error; // propagate to MessageInput so it can restore the draft
}
}
