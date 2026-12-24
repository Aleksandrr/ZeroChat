/**
 * Incoming 1:1 message pipeline: reply normalization, system-message
 * routing, Signal decryption with retry accounting, attachment
 * extraction, IndexedDB persistence, unread/mark-read batching (U8),
 * notification fan-out and the three-layer chat-list update.
 * Extracted from useChatWebSocket.ts (RULES.md §1.11); logic verbatim.
 */

import type { QueryClient } from '@tanstack/react-query';
import type React from 'react';

import type { SignalContextType } from '@/contexts/SignalContext';
import type { WebSocketContextType } from '@/contexts/WebSocketContext';
import { t } from '@/i18n';
import { chatListCoordinator } from '@/lib/chat-coordinator';
import { resolveDisplayName } from '@/lib/contacts/contacts-utils';
import { CALL_KEY_EVENT, type CallKeyEventPayload, parseCallKeyEvent } from '@/lib/livekit/e2ee-keys';
import { prefetchAttachmentMedia } from '@/lib/media/media-resolver';
import { resetUnreadCount, setUnreadCount, storeMessage } from '@/lib/messages/db';
import { watchIncomingIdentity } from '@/lib/signal/tofu-watch';
import { base64ToUint8Array } from '@/lib/utils/buffer';
import { fileLogger } from '@/lib/utils/file-logger';
import { uuid } from '@/lib/utils/uuid';
import { queryKeys } from '@/queries/keys';
import { chatService } from '@/services/chat';
import { notifyForIncomingMessage } from '@/services/notifications';
import { userCacheService } from '@/services/user-cache';
import { useUnreadStore } from '@/stores';
import { toast } from '@/stores/toast-store';
import type { Attachment, Chat, Message } from '@/types';

import { type InternalWSChatMessage, MAX_DECRYPTION_FAILURES, SYSTEM_CHAT_ID_KEY } from './ws-handler-types';
import { buildIncomingChatUpdater } from './ws-incoming-chat-update';


export interface IncomingMessageDeps {
  user: { id: string; username: string } | null;
  signal: SignalContextType;
  ws: WebSocketContextType;
  setChats: React.Dispatch<React.SetStateAction<Chat[]>>;
  activeChatRef: React.MutableRefObject<Chat | null>;
  onNewMessage?: ((message: Message) => void) | undefined;
  queryClient: QueryClient;
  scheduleMarkRead: (chatId: string, messageId: string) => void;
  messageQueueRef: React.RefObject<InternalWSChatMessage[]>;
  pendingDecryptRef: React.RefObject<Map<string, InternalWSChatMessage>>;
  decryptionFailuresRef: React.RefObject<Map<string, number>>;
}

export async function processIncomingMessage(
  msg: InternalWSChatMessage,
  deps: IncomingMessageDeps,
): Promise<void> {
  const { user, signal, ws, setChats, activeChatRef, onNewMessage, queryClient, scheduleMarkRead, messageQueueRef, pendingDecryptRef, decryptionFailuresRef } = deps;
  const { chatId, content, senderId, senderUsername, senderDeviceId, timestamp, messageId, messageType, replyTo, replyToOriginalSenderId, unreadCount, isSelfDelivery, isSystem } = msg.payload;
  
  // Extract replyTo from metadata if not in payload (backward compatibility)
   // Normalize replyTo - handle both string and object cases
   let normalizedReplyTo: string | undefined;
   if (replyTo) {
     if (typeof replyTo === 'string') {
       normalizedReplyTo = replyTo;
     } else if (typeof replyTo === 'object' && replyTo !== null && 'id' in replyTo) {
       // If replyTo is an object with an id property, extract it
       normalizedReplyTo = (replyTo as { id: string }).id;
     }
   }
   // Also check metadata.replyTo if normalizedReplyTo is still undefined
   if (!normalizedReplyTo && msg.payload.metadata?.replyTo) {
     const metaReplyTo = msg.payload.metadata.replyTo;
     if (typeof metaReplyTo === 'string') {
       normalizedReplyTo = metaReplyTo;
     } else if (typeof metaReplyTo === 'object' && metaReplyTo !== null && 'id' in metaReplyTo) {
       normalizedReplyTo = (metaReplyTo as { id: string }).id;
     }
   }

   // Extract replyToOriginalSenderId from metadata if not in payload
   const replyToOriginalSenderIdFromMetadata = replyToOriginalSenderId || ((msg.payload.metadata as Record<string, unknown> | undefined)?.replyTo as { originalSenderId?: string } | undefined)?.originalSenderId;

  // Determine if this is a system message (check both flag and type)
  const isSystemMessage = isSystem || msg.payload.type === 'SYSTEM';
   
  // DEBUG: Log system message detection (DISABLED)
  // if (isSystemMessage) {
  //   console.log('[useChatWebSocket] Detected SYSTEM message:', {
  //     messageId,
  //     chatId,
  //     isSystem,
  //     payloadType: msg.payload.type,
  //     content: content,
  //     contentLength: content?.length
  //   });
  // }

  // Save system chat ID for quick access (even if already exists, overwrite to ensure it's set)
  if (isSystemMessage) {
    try {
      localStorage.setItem(SYSTEM_CHAT_ID_KEY, chatId);
    } catch (e) {
      console.error('[useChatWebSocket] Failed to save system chat ID:', e);
    }
  }

 if (!user) return;

  // CRITICAL FIX: Check if Signal is initialized (wasm ready)
  // Shared Worker messages can arrive before Signal is ready in a new tab
  if (!signal.isInitialized) {
    // console.warn('[useChatWebSocket] Signal not initialized, queuing message:', messageId);
    messageQueueRef.current.push(msg);
    return;
  }

    // Log incoming WebSocket message (DISABLED - too noisy)
    // fileLogger.logWebSocketMessageReceived(
    //   messageType === 3 || messageType === 2 ? 'encrypted_message' : 'text_message',
    //   chatId,
    //   senderId,
    //   0 // attachment count unknown at this stage
    // );

try {
  let decryptedContent: string;
  let extractedAttachments: Attachment[] | undefined;
  const decryptStartTime = Date.now();

  if (messageType === 3 || messageType === 2) {
    try {
      const ciphertext = base64ToUint8Array(content);
      const deviceId = senderDeviceId ? parseInt(senderDeviceId, 10) : 1;
      
      const ciphertextSize = ciphertext.byteLength;
      fileLogger.logDecryptionStart(messageId, `msg-${messageId}`, ciphertextSize, senderId);
      
      decryptedContent = await signal.decrypt(senderId, deviceId, ciphertext, messageType);
      
      const decryptDuration = Date.now() - decryptStartTime;
      fileLogger.logDecryptionComplete(messageId, `msg-${messageId}`, decryptedContent.length, decryptDuration);

       // Parse attachments from decrypted content if present
       try {
         const parsed = JSON.parse(decryptedContent);
         if (parsed.attachments && Array.isArray(parsed.attachments)) {
           extractedAttachments = (parsed.attachments as unknown[]).map((att): Attachment => {
             const a = att as {
               id: string;
               type: 'image' | 'video' | 'audio' | 'voice' | 'file';
               fileName?: string;
               size: number;
               mimeType: string;
               data?: string;
               contentHash?: string;
               // Streamed media channel (audit rec. P1-2):
               mediaId?: string;
               mediaKey?: string;
               mediaIv?: string;
               waveform?: number[];
             };
             return {
               id: a.id,
               type: a.type,
               fileName: a.fileName || 'unnamed',
               size: a.size,
               mimeType: a.mimeType,
               data: a.data, // Base64 data (inline path; absent for streamed)
               // Streamed references + AES-GCM key material (present
               // ONLY inside this decrypted content — never in any
               // server-visible envelope).
               mediaId: a.mediaId,
               mediaKey: a.mediaKey,
               mediaIv: a.mediaIv,
               waveform: a.waveform,
               contentHash: a.contentHash || a.id, // Use contentHash from attachment, fallback to id
             };
           });
            // Log attachment count and total size (DISABLED)
            // const totalSize = (parsed.attachments as unknown[]).reduce((sum: number, att) => {
            //   const a = att as { size?: number };
            //   return sum + (a.size || 0);
            // }, 0);
            // console.log(`[useChatWebSocket] Decrypted ${extractedAttachments?.length} attachments, total size: ${totalSize} bytes`);
            // For messages with attachments, use the text field (or empty if missing)
           if (typeof parsed === 'object' && parsed !== null && 'text' in parsed) {
             decryptedContent = (parsed as { text?: string }).text ?? '';
           } else {
             decryptedContent = '';
           }
         }

         // Relay capture (owner directive 2026-09-19): the server drops
         // streamed media after delivery — grab this device's copy into
         // the IndexedDB cache while the blob is still relayed. Fire-and-
         // forget: the queue is sequential and never throws. Refusal
         // context lets a full device storage notify the SENDER via the
         // command bus (media.delivery_refused).
         if (extractedAttachments) {
           for (const att of extractedAttachments) {
             prefetchAttachmentMedia(att, messageId && user ? {
               senderId,
               currentUserId: user.id,
               chatId,
               messageId,
             } : undefined);
           }
         }
         // If no attachments, decryptedContent remains the original decrypted string (no change)
       } catch {
         // Not JSON, decryptedContent remains the original decrypted string (no change)
       }
      
      // Reset decryption failure counter on successful decrypt
      const failKey = `${senderId}:${deviceId}`;
      if (decryptionFailuresRef.current.has(failKey)) {
        decryptionFailuresRef.current.delete(failKey);
      }

      // TOFU (iter #68): a PreKeyMessage (type 3) just created a NEW
      // session with the sender — watchIncomingIdentity owns all the
      // eligibility branching (type-3 only, never self-delivery) and the
      // fetch+compare against the first-seen identity key. Fire-and-forget
      // by contract: a TOFU hiccup must never block message delivery.
      watchIncomingIdentity(
        messageType,
        senderId,
        user.id,
        (id) => chatService.getRemoteIdentityKey(id),
        () => {
          toast.warning(
            t('safety.identityChangedTitle'),
            t('safety.identityChangedToast', { username: senderUsername || senderId }),
          );
        },
      );
    } catch (decryptError) {
      console.warn('[useChatWebSocket] Decryption failed:', decryptError);

      const failedDeviceId = senderDeviceId ? parseInt(senderDeviceId, 10) : 1;
      const failKey = `${senderId}:${failedDeviceId}`;
      const failures = (decryptionFailuresRef.current.get(failKey) ?? 0) + 1;
      decryptionFailuresRef.current.set(failKey, failures);

      // PREKEY_NOT_FOUND can never succeed on retry — the prekey the
      // message references is gone from our WASM store (e.g. after the
      // sender rotated keys / device re-registration). Only the SENDER
      // can recover by re-establishing a session with our CURRENT
      // bundle and resending. Request the retry immediately instead of
      // burning through the 3-failure threshold.
      const isPreKeyMissing = (decryptError as { code?: string })?.code === 'PREKEY_NOT_FOUND';

      if (failures >= MAX_DECRYPTION_FAILURES || isPreKeyMissing) {
        decryptionFailuresRef.current.delete(failKey);
        signal.archiveSession(senderId, failedDeviceId).catch(() => { /* ignore */ });
        ws.sendMessageRetryRequest(messageId, chatId, senderId, failedDeviceId);
      }

      decryptedContent = t('messages.decryptFailed', { sender: senderId });
      pendingDecryptRef.current.set(messageId, msg);
    }
  } else {
    decryptedContent = content;
    // For non-encrypted messages, check payload.attachments (legacy)
       extractedAttachments = msg.payload.attachments?.map(att => ({
         id: att.id,
         type: att.type,
         fileName: att.fileName || 'unnamed',
         size: att.size,
         mimeType: att.mimeType,
         data: att.data,
         contentHash: att.id, // Use id as contentHash for legacy attachments
       }));
  }

  // Use extracted attachments from decrypted content, or fallback to payload.attachments
   const storageAttachments: Attachment[] | undefined = extractedAttachments || (msg.payload.attachments ? msg.payload.attachments.map(att => ({
     id: att.id,
     type: att.type,
     fileName: att.fileName || 'unnamed',
     size: att.size,
     mimeType: att.mimeType,
     data: att.data,
     contentHash: att.id, // Use id as contentHash for legacy attachments
   })) : undefined);
  
    // DEBUG: Log attachments to verify data is present (DISABLED)
    // console.log('[useChatWebSocket] storageAttachments:', JSON.stringify(storageAttachments?.map(a => ({
    //   id: a.id,
    //   type: a.type,
    //   fileName: a.fileName,
    //   hasData: !!a.data,
    //   dataLength: a.data?.length,
    //   mimeType: a.mimeType,
    //   size: a.size,
    //   contentHash: a.contentHash
    // })), null, 2));

    // DEBUG: Log incoming message before creating Message object (DISABLED)
    // console.log('[useChatWebSocket] Processing message:', {
    //   messageId: messageId,
    //   chatId: chatId,
    //   senderId: senderId,
    //   payloadType: msg.payload.type,
    //   payloadReplyTo: msg.payload.replyTo,
    //   payloadMetadata: msg.payload.metadata,
    //   isSystem: isSystem,
    // });

    // Determine message type
    let messageTypeStr: 'TEXT' | 'IMAGE' | 'FILE' | 'AUDIO' | 'VIDEO' | 'SYSTEM' = 'TEXT';
    if (isSystem || msg.payload.type === 'SYSTEM') {
      messageTypeStr = 'SYSTEM';
    } else if (storageAttachments && storageAttachments.length > 0) {
      // Use type from first attachment or from payload.type
      const attachmentType = storageAttachments[0]!.type;
      if (attachmentType === 'image') messageTypeStr = 'IMAGE';
      else if (attachmentType === 'video') messageTypeStr = 'VIDEO';
      else if (attachmentType === 'audio') messageTypeStr = 'AUDIO';
      else if (attachmentType === 'file') messageTypeStr = 'FILE';
    } else if (msg.payload.type) {
      // Use payload type if provided
      messageTypeStr = msg.payload.type as 'TEXT' | 'IMAGE' | 'FILE' | 'AUDIO' | 'VIDEO' | 'SYSTEM';
    }

    // E2EE call key (iter58): recognize the call_key payload in the
    // DECRYPTED content and broadcast it on the window bus so the call
    // contexts can arm insertable streams BEFORE accepting. The key
    // itself never transits the server in the clear (call-key-transport.ts).
    const callKeyEvent = parseCallKeyEvent({ content: decryptedContent });
    if (callKeyEvent) {
      window.dispatchEvent(
        new CustomEvent<CallKeyEventPayload>(CALL_KEY_EVENT, { detail: callKeyEvent }),
      );
    }
    // UI-visible text: transport artifacts get a localized placeholder —
    // the raw JSON stays ONLY in the stored history (the late-join key
    // scan reads it) and never reaches previews or bubbles.
    const displayContent = callKeyEvent ? t('call.keyPreview') : decryptedContent;

     const newMessage: Message = {
       id: messageId || uuid(),
       chatId,
      senderId,
      content: displayContent,
      type: messageTypeStr,
      status: 'DELIVERED',
      createdAt: new Date(timestamp || Date.now()).toISOString(),
      // Use normalized replyTo
      replyTo: normalizedReplyTo,
      replyToOriginalSenderId: replyToOriginalSenderIdFromMetadata,
      metadata: msg.payload.metadata,
      attachments: storageAttachments,
    };

     // DEBUG: Log message creation (DISABLED - too noisy)
     // console.log('[useChatWebSocket] Created message:', {
     //   id: newMessage.id,
     //   type: newMessage.type,
     //   content: newMessage.content,
     //   contentLength: newMessage.content?.length,
     //   isSystem: isSystemMessage,
     //   chatId: newMessage.chatId,
     //   replyTo: newMessage.replyTo,
     //   replyToOriginalSenderId: newMessage.replyToOriginalSenderId,
     //   senderId: newMessage.senderId,
     //   isOwn: senderId === user?.id,
     //   // Debug: what came from decryption
     //   msgReplyTo: replyTo,
     //   metadataReplyTo: msg.payload.metadata?.replyTo,
     // });

     // Save to IndexedDB
     
     await storeMessage({
       id: newMessage.id,
       chatId,
       senderId,
       senderUsername,
       senderDeviceId: parseInt(senderDeviceId, 10) || 0,
       content: decryptedContent,
       timestamp: timestamp || Date.now(),
       createdAt: Date.now(),
       messageType,
       isOutgoing: false,
       status: 'delivered',
       type: newMessage.type,
       replyTo: normalizedReplyTo,
       replyToOriginalSenderId: replyToOriginalSenderIdFromMetadata,
       metadata: msg.payload.metadata,
       attachments: storageAttachments,
       isPinned: false,
      editedAt: 0,
    });

    // Cache the message sender (skips forwarded messages automatically)
    try {
      await userCacheService.cacheSender(
        senderId,
        senderUsername || senderId,
        chatId,
        undefined,
        msg.payload.metadata
      );
    } catch (error) {
      console.error('[useChatWebSocket] Failed to cache message sender:', error);
    }

  void queryClient.invalidateQueries({
    queryKey: queryKeys.messages.chat(chatId),
  });
  
   // Invalidate chats cache to refresh sidebar
   void queryClient.invalidateQueries({
     queryKey: queryKeys.chats.lists(),
   });

   // Send ACK for pending messages — confirms receipt + processing.
   // Server deletes the pending message from DB only after ACK.
   // Without this, `resetStaleDelivering` would re-deliver the same
   // pending message after ACK_TIMEOUT_MS, producing duplicates.
   if (msg.payload?.isPending || msg.payload?.metadata?.pendingDeviceId) {
     const ackMessageId = msg.payload?.messageId;
     if (ackMessageId) {
       try {
         ws.sendMessageAck(ackMessageId);
       } catch (e) {
         console.warn('[useChatWebSocket] Failed to send message_ack:', e);
       }
     }
   }

   // Update unread count
   const isSelfDeliveryMessage = isSelfDelivery !== undefined ? isSelfDelivery : senderId === user?.id;
   const isInActiveChat = activeChatRef.current?.id === chatId;
   const systemChatId = localStorage.getItem(SYSTEM_CHAT_ID_KEY);
   const isSystemChat = chatId === systemChatId;
   
   let newUnreadCount: number;
   if (isSystemMessage) {
     // System chat: always increment when not active, reset when active
     if (isInActiveChat) {
       newUnreadCount = 0;
       await resetUnreadCount(chatId);
     } else {
       // Increment unread count for system notifications
       const currentCount = useUnreadStore.getState().getUnreadCount(chatId);
       newUnreadCount = currentCount + 1;
       await setUnreadCount(chatId, newUnreadCount);
     }
   } else if (isSelfDeliveryMessage) {
     if (isSystemChat) {
       // For system chat, self-delivery (e.g., verification code) should not affect unread count
       newUnreadCount = useUnreadStore.getState().getUnreadCount(chatId) ?? 0;
       // Do not call resetUnreadCount; we'll sync with store later
     } else {
       newUnreadCount = 0;
       await resetUnreadCount(chatId);
     }
   } else if (isInActiveChat) {
     newUnreadCount = 0;
     await resetUnreadCount(chatId);
   } else if (unreadCount !== undefined) {
     newUnreadCount = unreadCount;
     await setUnreadCount(chatId, unreadCount);
   } else {
     const currentCount = useUnreadStore.getState().getUnreadCount(chatId);
     newUnreadCount = currentCount > 0 ? currentCount : 1;
     await setUnreadCount(chatId, newUnreadCount);
   }

    // Also update Zustand store for unread counts (separate from chats array)
    // This allows ChatList to subscribe to unreadCount changes without re-rendering on every message
    useUnreadStore.getState().setUnreadCount(chatId, newUnreadCount);

   // Resolve display name for new chat (if needed)
   // Always resolve sender's name with isForwarded=false because senderId is the person
   // who sent this message to the chat (the forwarder), not the original author.
   const displayName = await resolveDisplayName(senderId, chatId, false);

   // Desktop-уведомление (feature: notifications/mutes). Гейт теми же
   // условиями, что и unread-бейдж: newUnreadCount > 0 уже исключает
   // активный чат и self-delivery эхо. Дальше сервис сам проверяет
   // настройки, персональный мьют чата, разрешение и дедуп.
   // E2EE-ключ звонка — машинный артефакт: уведомления для него запрещены.
   if (newUnreadCount > 0 && !isSelfDeliveryMessage && !callKeyEvent) {
     void notifyForIncomingMessage({
       chatId,
       senderName: displayName || senderUsername || 'ZeroChat',
       preview: displayContent,
       messageType: messageTypeStr,
       isInActiveChat: false, // уже исключено условием newUnreadCount > 0
     });
   }

  // Update chats list
  // The transformation is applied to THREE layers at once:
  //   1. ChatContext state (setChats)
  //   2. TanStack Query cache — ChatList renders `queryChats ?? contextChats`,
  //      so without patching the query cache the sidebar stays stale
  //   3. ChatListCoordinator in-memory cache — otherwise the next
  //      `getChats()` within its 60s STALE_TIME would undo the update
  const applyIncomingMessage = buildIncomingChatUpdater({
    chatId, senderId, senderDeviceId, displayName, user, isSystemMessage,
    messageId, decryptedContent: displayContent, messageTypeStr, storageAttachments,
    newUnreadCount, timestamp,
  });

  // Side effect (moved out of the state updater to keep it pure):
  // U8: batch markRead into a 300ms debounced WS send instead of
  // firing one sendMarkRead per incoming message.
  if (isInActiveChat && ws.isConnected) {
    scheduleMarkRead(chatId, messageId);
  }

  setChats(applyIncomingMessage);
  queryClient.setQueryData<Chat[]>(queryKeys.chats.lists(), (prev) =>
    prev ? applyIncomingMessage(prev) : prev,
  );
  chatListCoordinator.patchChats(applyIncomingMessage);

  onNewMessage?.(newMessage);
} catch (error) {
  console.error('[useChatWebSocket] Failed to process message:', error);
}
}
