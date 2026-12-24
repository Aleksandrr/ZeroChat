/**
 * Per-chat-type send paths for file uploads: group (SenderKey + SKDM),
 * favorites (local echo + own-device fan-out) and private (multi-device
 * fan-out with retry records). Extracted from useFileUpload.ts
 * (RULES.md §1.11); logic preserved verbatim.
 */

import type { QueryClient } from '@tanstack/react-query';

import type { SignalContextType } from '@/contexts/SignalContext';
import type { WebSocketContextType } from '@/contexts/WebSocketContext';
import { t } from '@/i18n';
import type { SendMode } from '@/lib/media';
import {
  buildEncryptedContentAttachments,
  buildEnvelopeAttachments,
  buildStoredAttachments,
  enforceFrameBudget,
  type PipelineEntry,
} from '@/lib/media/attachment-pipeline';
import { storeMessage, storeMessageRecord } from '@/lib/messages';
import { getCurrentDeviceId } from '@/lib/signal';
import type { EncryptedMessage } from '@/lib/signal/types';
import { uint8ArrayToBase64 } from '@/lib/utils/buffer';
import { fileLogger } from '@/lib/utils/file-logger';
import { queryKeys } from '@/queries/keys';
import { chatService } from '@/services/chat';

import type { UseFileUploadOptions } from './useFileUpload';

// Message record expiry for retry mechanism (7 days)
const MESSAGE_RECORD_EXPIRY_DAYS = 7;

// Encrypted device message for multi-device sync
interface EncryptedDeviceMessage {
  deviceId: number;
  content: string; // base64 encoded encrypted content
  messageType: number;
}

export interface SendPathDeps {
  chatId: string;
  recipientId?: string | undefined;
  caption?: string | undefined;
  mode: SendMode;
  attachments: PipelineEntry[];
  user: { id: string; username?: string | undefined };
  signal: SignalContextType;
  ws: WebSocketContextType;
  queryClient: QueryClient;
  onMessageSent?: UseFileUploadOptions['onMessageSent'];
  ensureSession: (targetUserId: string, deviceId: number) => Promise<void>;
}

/** Group path: SenderKey-encrypted message with SKDM distribution. */
export async function sendGroupAttachments(
  deps: SendPathDeps,
) {
  const { chatId, caption, mode, attachments, user, signal, ws, queryClient, onMessageSent } = deps;

// Group message with attachments
const encryptionStartTime = Date.now();
fileLogger.logEncryptionStart(chatId, `group-${attachments.length} files`, attachments.length, 1);

// SECURITY (audit rec. P1-2): group frames hold ONE ciphertext
// copy (sender key) — multiplier 1; oversized inline entries
// are converted to streaming by the per-file threshold above.
await enforceFrameBudget(attachments, 1);

// Include attachments in encrypted content
const messageContent = JSON.stringify({
  text: caption || '',
  attachments: buildEncryptedContentAttachments(attachments),
});

// Initialize Sender Key and get distribution message (SKDM)
const skdm = await signal.initializeSenderKey(chatId);
const skdmBase64 = uint8ArrayToBase64(skdm);

const encrypted: EncryptedMessage = await signal.encryptGroupMessage(
  chatId,
  messageContent
);

const encryptionDuration = Date.now() - encryptionStartTime;
fileLogger.logEncryptionComplete(chatId, `group-${attachments.length} files`, encrypted.body.length, encryptionDuration);

// Convert encrypted body to base64
const encryptedContent = uint8ArrayToBase64(encrypted.body);

// Log WebSocket message
fileLogger.logWebSocketMessageSent(
  'group_message',
  chatId,
  attachments.length,
  encryptedContent.length
);

// Send group message. Streamed attachments are declared in the
// server-visible envelope (mediaId only — never key/iv) so the
// backend can bind them to this chat for participant downloads.
const envelopeAttachments = buildEnvelopeAttachments(attachments);
const sentMessageId = await ws.sendGroupMessage(
  chatId,
  user.id,
  signal.getDeviceId()?.toString() || '1',
  encryptedContent,
  undefined,
  undefined,
  undefined,
  envelopeAttachments.length > 0 ? envelopeAttachments : undefined,
  skdmBase64 // senderKeyDistribution
);

// Log success
const fileIds = attachments.map(a => a.id);
fileLogger.logSendSuccess(chatId, fileIds, `msg-${Date.now()}`, Date.now() - encryptionStartTime);

// Save sent message to IndexedDB for sender with attachments
if (user) {
  const currentDeviceId = signal.getDeviceId() || 0;

  // Streamed entries carry mediaId/key/iv (no data) — the local
  // plaintext cache makes the own-message echo instant.
  const attachmentsForStore = buildStoredAttachments(attachments);

   try {
     const messageType = mode === 'photo' ? 'IMAGE' : mode === 'video' ? 'VIDEO' : mode === 'audio' ? 'AUDIO' : 'FILE';
     await storeMessage({
       id: sentMessageId,
       chatId,
       senderId: user.id,
       senderUsername: user.username,
       senderDeviceId: currentDeviceId,
       content: caption || '',
       timestamp: Date.now(),
       createdAt: Date.now(),
       messageType: encrypted.type,
       isOutgoing: true,
       status: 'sent',
       attachments: attachmentsForStore,
       type: messageType,
     });

      void queryClient.invalidateQueries({
        queryKey: queryKeys.messages.chat(chatId),
      });

      void onMessageSent?.({
        id: sentMessageId,
        chatId,
        content: caption || '',
        attachments: attachmentsForStore,
      });
  } catch (err) {
    console.error('[useFileUpload] Failed to store sent group message:', err);
  }
}
}

/** Favorites path: local echo + fan-out to own other devices. */
export async function sendFavoritesAttachments(
  deps: SendPathDeps,
) {
  const { chatId, recipientId, caption, mode, attachments, user, signal, ws, queryClient, onMessageSent, ensureSession } = deps;

// Favorites message with attachments (multi-device sync for same user)
if (!user || !recipientId) {
  throw new Error('User not authenticated or recipientId missing');
}

const currentDeviceId = getCurrentDeviceId() || 0;
const timestamp = Date.now();
const tempId = `temp-${Date.now()}`;

const attachmentsForStore = buildStoredAttachments(attachments);

const messageType = mode === 'photo' ? 'IMAGE' : mode === 'video' ? 'VIDEO' : mode === 'audio' ? 'AUDIO' : 'FILE';

// 1. LOCAL ECHO: Save message locally first (unencrypted for local storage)
const localMessage = {
  id: tempId,
  chatId,
  senderId: user.id,
  senderUsername: user.username,
  senderDeviceId: currentDeviceId,
  content: caption || '',
  type: messageType,
  messageType: 0, // Plaintext message type
  isOutgoing: true,
  status: 'sending' as const,
  createdAt: timestamp,
  timestamp,
  attachments: attachmentsForStore,
};

try {
  await storeMessage(localMessage);

  // Invalidate queries to refresh UI
  void queryClient.invalidateQueries({
    queryKey: queryKeys.messages.chat(chatId),
  });
  void queryClient.invalidateQueries({
    queryKey: queryKeys.chats.lists(),
  });

  // Notify parent component about new message (for UI update)
  void onMessageSent?.({
    id: tempId,
    chatId,
    content: caption || '',
    attachments: attachmentsForStore,
  });

  // Dispatch event to scroll to bottom
  window.dispatchEvent(new CustomEvent('zerochat:message-sent'));
} catch (error) {
  console.error('[useFileUpload] Failed to save local echo for favorites:', error);
  throw error;
}

// 2. MULTI-DEVICE ENCRYPTION: Encrypt for other devices
const encryptedDevices: EncryptedDeviceMessage[] = [];

try {
  // Get own devices (excluding current)
  const allDevices = await chatService.getRecipientDevices(recipientId);
  const otherDevices = allDevices.filter(d => d.deviceId !== currentDeviceId);

  // Establish sessions sequentially
  for (const device of otherDevices) {
    await ensureSession(recipientId, device.deviceId);
  }

  // SECURITY (audit rec. P1-2): one ciphertext copy per other
  // device shares the favorites_message frame — enforce the
  // frame budget against that fan-out before building content.
  await enforceFrameBudget(attachments, Math.max(1, otherDevices.length));

  // Prepare message content with attachments
  const messageContent = JSON.stringify({
    text: caption || '',
    attachments: buildEncryptedContentAttachments(attachments),
  });

  // Encrypt for each device sequentially
  for (const device of otherDevices) {
    const encrypted = await signal.encrypt(recipientId, device.deviceId, messageContent);
    encryptedDevices.push({
      deviceId: device.deviceId,
      content: uint8ArrayToBase64(encrypted.body),
      messageType: encrypted.type,
    });
  }
} catch (error) {
  console.error('[useFileUpload] Failed to encrypt for devices:', error);
  // Continue to send even if encryption failed for some devices
}

// 3. SEND VIA WEBSOCKET
try {
  // Streamed attachments are declared in the server-visible
  // envelope (mediaId only) for chat binding / download ACL.
  const envelopeAttachments = buildEnvelopeAttachments(attachments);
  await ws.send('favorites_message', {
    chatId,
    messages: encryptedDevices,
    replyTo: undefined,
    attachments: envelopeAttachments.length > 0 ? envelopeAttachments : undefined,
  });
  // No need to update status - it remains 'sending' until ack received
} catch (error) {
  console.error('[useFileUpload] Failed to send favorites via WebSocket:', error);
  // Update local message status to failed
  await storeMessage({
    ...localMessage,
    status: 'failed',
  });
  throw error;
}
}

/** Private path: multi-device fan-out (recipient + own devices) with retry records. */
export async function sendPrivateAttachments(
  deps: SendPathDeps,
) {
  const { chatId, recipientId, caption, mode, attachments, user, signal, ws, queryClient, onMessageSent, ensureSession } = deps;

// Private message with attachments
if (!recipientId) {
  throw new Error('Recipient ID is required for private chat');
}

try {
  const currentDeviceId = signal.getDeviceId() || 0;

  // Get recipient devices using chatService (correct endpoint)
  const recipientDevices = await chatService.getRecipientDevices(recipientId);
  if (recipientDevices.length === 0) {
    throw new Error(t('attachments.error.noRecipientDevices'));
  }

  // Get sender's devices for self-delivery
  const senderDevices = await chatService.getRecipientDevices(user.id);
  const otherSenderDevices = senderDevices.filter(d => d.deviceId !== currentDeviceId);

  const encryptionStartTime = Date.now();
  const recipientDeviceCount = recipientDevices.length;

  fileLogger.logEncryptionStart(
    chatId,
    `private-${attachments.length} files`,
    attachments.length * recipientDeviceCount,
    recipientDeviceCount
  );

  // Establish sessions with all recipient devices SEQUENTIALLY
  for (const device of recipientDevices) {
    await ensureSession(recipientId, device.deviceId);
  }

  // Establish sessions with sender's other devices SEQUENTIALLY
  for (const device of otherSenderDevices) {
    await ensureSession(user.id, device.deviceId);
  }

  // SECURITY (audit rec. P1-2): every device gets its own
  // ciphertext copy inside ONE multi_message frame — the inline
  // budget must account for the full fan-out (recipient +
  // sender's other devices); larger entries are streamed.
  await enforceFrameBudget(
    attachments,
    recipientDevices.length + otherSenderDevices.length
  );

   // Prepare message content with attachments (will be encrypted)
    const messageContent = JSON.stringify({
      text: caption || '',
      attachments: buildEncryptedContentAttachments(attachments),
    });

  // Encrypt for each recipient device SEQUENTIALLY
  const recipientMessages: { deviceId: number; content: string; messageType: number }[] = [];
  for (const device of recipientDevices) {
    const encrypted = await signal.encrypt(
      recipientId,
      device.deviceId,
      messageContent
    );
    const encryptedBase64 = uint8ArrayToBase64(encrypted.body);
    recipientMessages.push({
      deviceId: device.deviceId,
      content: encryptedBase64,
      messageType: encrypted.type,
    });

    fileLogger.logEncryptionComplete(
      chatId,
      `private-device-${device.deviceId}`,
      encrypted.body.length,
      0 // Not tracking per-device time in sequential mode
    );
  }

  // Encrypt for sender's other devices SEQUENTIALLY
  let senderMessages: { deviceId: number; content: string; messageType: number }[] | undefined;
  if (otherSenderDevices.length > 0) {
    senderMessages = [];
    for (const device of otherSenderDevices) {
      const encrypted = await signal.encrypt(
        user.id,
        device.deviceId,
        messageContent
      );
      const encryptedBase64 = uint8ArrayToBase64(encrypted.body);
      senderMessages.push({
        deviceId: device.deviceId,
        content: encryptedBase64,
        messageType: encrypted.type,
      });
    }
  }

   // Streamed attachments are declared in the server-visible
   // envelope (mediaId only) for chat binding / download ACL.
   const envelopeAttachments = buildEnvelopeAttachments(attachments);
   const messageId = await ws.sendMultiDeviceMessage(
     chatId,
     recipientId,
     recipientMessages,
     senderMessages,
     envelopeAttachments.length > 0 ? envelopeAttachments : undefined
   );

   // Save MessageRecords for retry mechanism (for recipient devices)
   const now = Date.now();
   for (const { deviceId } of recipientMessages) {
     const recordId = `${messageId}-${deviceId}`;
     await storeMessageRecord({
       id: recordId,
       originalMessageId: messageId,
       recipientId: recipientId,
        recipientDeviceId: deviceId,
        plaintext: JSON.stringify({
          text: caption || '',
          attachments: buildEncryptedContentAttachments(attachments),
        }),
       chatId: chatId,
       createdAt: now,
       expiresAt: now + MESSAGE_RECORD_EXPIRY_DAYS * 24 * 60 * 60 * 1000,
     }).catch(err => console.warn('[useFileUpload] Failed to store MessageRecord:', err));
   }

  // Log success
  const fileIds = attachments.map(a => a.id);
  fileLogger.logSendSuccess(chatId, fileIds, `msg-${messageId}`, Date.now() - encryptionStartTime);

  // Save sent message to IndexedDB for sender (self-delivery doesn't include current device)
  if (user) {
    const currentDeviceId = signal.getDeviceId() || 0;

     // Streamed entries carry mediaId/key/iv; the local
     // plaintext cache keeps the own-message echo instant.
     const attachmentsForStore = buildStoredAttachments(attachments);

     try {
       const messageType = mode === 'photo' ? 'IMAGE' : mode === 'video' ? 'VIDEO' : mode === 'audio' ? 'AUDIO' : 'FILE';
       await storeMessage({
         id: messageId,
         chatId,
         senderId: user.id,
         senderUsername: user.username,
         senderDeviceId: currentDeviceId,
         content: caption || '',
         timestamp: Date.now(),
         createdAt: Date.now(),
         messageType: recipientMessages[0]?.messageType || 2,
         isOutgoing: true,
         status: 'sent',
         attachments: attachmentsForStore,
         type: messageType,
       });

       void queryClient.invalidateQueries({
         queryKey: queryKeys.messages.chat(chatId),
       });

       void onMessageSent?.({
         id: messageId,
         chatId,
         content: caption || '',
         attachments: attachmentsForStore,
       });
    } catch (err) {
      console.error('[useFileUpload] Failed to store sent message:', err);
      // Continue - message was sent, just local storage failed
    }
  }
} catch (error) {
  console.error('[useFileUpload] Failed to send private file:', error);
  throw error;
}
}

