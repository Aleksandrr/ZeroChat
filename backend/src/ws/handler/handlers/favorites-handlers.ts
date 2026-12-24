/**
 * Favorites ("Saved Messages") message flow: self-delivery of the
 * user's own notes to their other devices.
 * Extracted from multi-device-handlers.ts (RULES.md §1.11).
 */
import { prisma } from '../../../prisma/client.js';
import type { FavoritesMessagePayload, FileRateLimitErrorDetails, PayloadSizeErrorDetails } from '../../types.js';
import { WebSocketClient } from '../client.js';
import { WebSocketManager } from '../../manager.js';
import { checkQuotaForBatch, getUserStorageQuota, formatBytes } from '../../../services/storage-quota.js';
import {
  checkFileRateLimit,
  hasAttachments,
  getMessageSize,
  FILE_RATE_LIMITS
} from '../../../middleware/message-validation.js';
import { linkMediaForChat } from '../helpers.js';
import { config } from '../../../config/index.js';


/**
 * Handle favorites/saved message (multi-device to self)
 *
 * Key differences from regular multi-device message:
 * - recipientId = senderUserId (sending to yourself)
 * - NO echo to sending device (local echo handled by client IndexedDB)
 * - Deliver only to OTHER devices of the user (excluding senderDeviceId)
 *
 * This implements the Local Echo pattern: messages are saved locally first,
 * then sent to other devices. No need for server echo back to sender.
 */
export async function handleFavoritesMessage(
  payload: FavoritesMessagePayload,
  sender: WebSocketClient,
  manager: WebSocketManager,
  _sendDeliveryStatus: (
    client: WebSocketClient,
    messageId: string,
    chatId: string,
    status: 'sent' | 'delivered' | 'read' | 'failed',
    deviceId?: number | string
  ) => void
): Promise<void> {
  try {
    if (!payload || !payload.chatId || !Array.isArray(payload.messages)) {
      console.warn('[WS] Invalid favorites_message payload:', payload);
      return;
    }

    const senderUserId = sender.getUserId();
    const senderDeviceId = sender.getDeviceId();

    // SECURITY (audit rec. P1-2): bind streamed media objects to the
    // favorites chat (owner-only path).
    await linkMediaForChat(payload.attachments, payload.chatId, senderUserId);

    // ========== MESSAGE SIZE VALIDATION ==========
    // Calculate total payload size from all encrypted messages
    let totalPayloadSize = 0;
    for (const msg of payload.messages) {
      totalPayloadSize += getMessageSize(msg.content);
    }

    // Check max message size
    if (totalPayloadSize > FILE_RATE_LIMITS.maxPayloadSize) {
      const errorDetails: PayloadSizeErrorDetails = {
        code: 'PAYLOAD_TOO_LARGE',
        actualSize: totalPayloadSize,
        maxSize: FILE_RATE_LIMITS.maxPayloadSize
      };
      sender.send({
        type: 'error',
        payload: {
          code: 'PAYLOAD_TOO_LARGE',
          message: `Message payload too large: ${formatBytes(totalPayloadSize)} exceeds maximum ${formatBytes(FILE_RATE_LIMITS.maxPayloadSize)}`,
          details: errorDetails
        },
        timestamp: Date.now(),
        id: crypto.randomUUID()
      });
      return;
    }

    // Check file rate limits for messages with attachments
    if (hasAttachments(payload.attachments)) {
      const rateLimitCheck = await checkFileRateLimit(senderUserId, totalPayloadSize);
      if (!rateLimitCheck.allowed) {
        const errorDetails: FileRateLimitErrorDetails = {
          code: rateLimitCheck.reason || 'RATE_LIMIT_MESSAGES',
          retryAfter: rateLimitCheck.retryAfter || 60,
          currentMessages: rateLimitCheck.currentMessages || 0,
          currentBytes: rateLimitCheck.currentBytes || 0,
          limitMessages: config.fileRateLimits.messagesPerMinute,
          limitBytes: config.fileRateLimits.bytesPerHour
        };
        sender.send({
          type: 'error',
          payload: {
            code: 'RATE_LIMIT_EXCEEDED',
            message: `File message rate limit exceeded. ${rateLimitCheck.reason === 'RATE_LIMIT_MESSAGES'
              ? `Maximum ${config.fileRateLimits.messagesPerMinute} messages per minute.`
              : `Maximum ${formatBytes(config.fileRateLimits.bytesPerHour)} per hour.`}`,
            details: errorDetails
          },
          timestamp: Date.now(),
          id: crypto.randomUUID()
        });
        return;
      }
    }
     // ========== END MESSAGE SIZE VALIDATION ==========

     // Use client-provided messageId if available, otherwise generate one
     const messageId = payload.messageId || crypto.randomUUID();

     // Verify this is a favorites chat
    const chat = await prisma.chat.findUnique({
      where: { id: payload.chatId },
      select: { type: true, createdById: true }
    });

    if (!chat || chat.type !== 'FAVORITES') {
      console.warn('[WS] favorites_message sent to non-favorites chat:', payload.chatId);
      sender.send({
        type: 'error',
        payload: { code: 400, message: 'Invalid chat type for favorites message' },
        timestamp: Date.now(),
        id: crypto.randomUUID()
      });
      return;
    }

    // Verify sender is the owner of the favorites chat
    if (chat.createdById !== senderUserId) {
      console.warn('[WS] favorites_message from non-owner:', senderUserId);
      sender.send({
        type: 'error',
        payload: { code: 403, message: 'Not authorized to post in this favorites chat' },
        timestamp: Date.now(),
        id: crypto.randomUUID()
      });
      return;
    }

    // Get sender's username
    const senderUser = await prisma.user.findUnique({
      where: { id: senderUserId },
      select: { username: true }
    });

    // Get all sender's devices for tracking delivery
    const senderDevices = await prisma.device.findMany({
      where: { userId: senderUserId, isActive: true },
      select: { deviceId: true, signalDeviceId: true }
    });

    // Get online clients for this user (excluding the sending device)
    const senderOnlineClients = manager.getClientsByUserId(senderUserId)
      .filter(c => c.getDeviceId() !== senderDeviceId);

    const deliveredToDeviceIds: string[] = [];

    // Update chat's updatedAt timestamp
    await prisma.chat.update({
      where: { id: payload.chatId },
      data: { updatedAt: new Date() }
    });

    // Deliver to sender's OTHER online devices only (NOT the sending device)

    for (const client of senderOnlineClients) {
      const clientSignalDeviceId = client.getSignalDeviceId();
      const encryptedMsg = payload.messages.find(
        m => m.deviceId === clientSignalDeviceId
      );


      if (encryptedMsg) {
        const sent = client.send({
          type: 'favorites_message',
          payload: {
            chatId: payload.chatId,
            senderId: senderUserId,
            senderUsername: senderUser?.username || senderUserId,
            senderDeviceId: sender.getSignalDeviceId(),
            content: encryptedMsg.content,
            messageId,
            timestamp: Date.now(),
            messageType: encryptedMsg.messageType,
            replyTo: payload.replyTo,
            attachments: payload.attachments,
            unreadCount: 0,  // Self-delivery: own message, no unread
            isFavorites: true,
            isSelfDelivery: true
          },
          timestamp: Date.now(),
          id: crypto.randomUUID()
        });

        if (sent) {
          deliveredToDeviceIds.push(client.getDeviceId());
        }
      }
    }

    // Store messages for offline devices (other devices, NOT the sending device)
    const allSenderDeviceIds = senderDevices.map(d => d.deviceId);
    const allOfflineSenderDevices = allSenderDeviceIds.filter(
      id => !deliveredToDeviceIds.includes(id) && id !== senderDeviceId
    );

    if (allOfflineSenderDevices.length > 0) {
      // ========== STORAGE QUOTA CHECK ==========
      // Calculate total payload size for all pending messages
      const estimatedMessageSize = payload.messages.length > 0
        ? payload.messages.reduce((sum, msg) => sum + (msg.content?.length || 0), 0) / payload.messages.length
        : 0;
      const estimatedTotalSize = Math.ceil(estimatedMessageSize * allOfflineSenderDevices.length * 0.75);

      // Check quota before storing
      const quotaCheck = await checkQuotaForBatch(senderUserId, estimatedTotalSize);
      if (!quotaCheck.allowed) {
        const quota = await getUserStorageQuota(senderUserId);
        console.warn(`[handleFavoritesMessage] Storage quota exceeded for user ${senderUserId}:`, {
          used: formatBytes(quota.usedBytes),
          max: formatBytes(quota.maxBytes),
          required: formatBytes(estimatedTotalSize),
          exceededBy: formatBytes(quotaCheck.exceededBy || 0)
        });

        // Send error to sender
        sender.send({
          type: 'error',
          payload: {
            code: 'STORAGE_QUOTA_EXCEEDED',
            message: `Storage quota exceeded. Used: ${formatBytes(quota.usedBytes)} of ${formatBytes(quota.maxBytes)}. ` +
                     `Required: ${formatBytes(estimatedTotalSize)} more.`,
            details: {
              code: 'STORAGE_QUOTA_EXCEEDED',
              usedBytes: quota.usedBytes,
              maxBytes: quota.maxBytes,
              availableBytes: quota.availableBytes,
              percentUsed: quota.percentUsed,
              requiredBytes: estimatedTotalSize
            }
          },
          timestamp: Date.now(),
          id: crypto.randomUUID()
        });

        // Don't store messages for offline devices, but continue to send ack
        // (online devices already received the message)
      } else {
      // ========== END STORAGE QUOTA CHECK ==========

      // Get all device IDs for metadata
      const allSenderSignalDeviceIds = senderDevices
        .map(d => d.signalDeviceId)
        .filter((id): id is number => id !== null);

      // Store encrypted messages for each offline device
      for (const encryptedMsg of payload.messages) {
        const device = senderDevices.find(d => d.signalDeviceId === encryptedMsg.deviceId);
        if (device && allOfflineSenderDevices.includes(device.deviceId)) {
          await prisma.message.create({
            data: {
              id: `${messageId}-${encryptedMsg.deviceId}`,
              chatId: payload.chatId,
              authorId: senderUserId,
              content: encryptedMsg.content,
              type: 'TEXT',
              encrypted: true,
              metadata: {
                recipientId: senderUserId, // Self-delivery
                recipientDeviceId: encryptedMsg.deviceId,
                senderDeviceId: sender.getSignalDeviceId(),
                messageType: encryptedMsg.messageType,
                deliveredTo: deliveredToDeviceIds,
                pendingDeviceId: device.deviceId,
                originalMessageId: messageId,
                isSelfDelivery: true,
                isFavorites: true,
                senderDevices: allSenderSignalDeviceIds,
              }
            }
          });
        }
      }
      } // Closing brace for else block (quota check passed)
    }

    // Send acknowledgment to sending device (no message content, just ack)
    sender.send({
      type: 'favorites_ack',
      payload: {
        messageId,
        chatId: payload.chatId,
        status: 'sent',
        deliveredToOtherDevices: deliveredToDeviceIds.length
      },
      timestamp: Date.now(),
      id: crypto.randomUUID()
    });

  } catch (error) {
    console.error('[WS] Favorites message handling error:', error);
    sender.send({
      type: 'error',
      payload: { code: 500, message: 'Failed to process favorites message' },
      timestamp: Date.now(),
      id: crypto.randomUUID()
    });
  }
}
