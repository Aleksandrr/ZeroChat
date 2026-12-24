import { prisma } from '../../../prisma/client.js';
import type {
  GroupMessagePayload,
  GroupMessageAckPayload,
  FileRateLimitErrorDetails,
  PayloadSizeErrorDetails
} from '../../types.js';
import { WebSocketClient } from '../client.js';
import { WebSocketManager } from '../../manager.js';
import {
  checkFileRateLimit,
  hasAttachments,
  getMessageSize,
  FILE_RATE_LIMITS
} from '../../../middleware/message-validation.js';
import { config } from '../../../config/index.js';
import { formatBytes } from '../../../services/storage-quota.js';
import { linkMediaForChat } from '../helpers.js';

/**
 * Handle group message
 * Receives encrypted group message and broadcasts to all group members
 */
export async function handleGroupMessage(
  payload: GroupMessagePayload,
  sender: WebSocketClient,
  manager: WebSocketManager
): Promise<void> {
  const { chatId, senderUserId, content, senderKeyId, replyTo, attachments, senderKeyDistribution, metadata } = payload;
  // Use client-provided messageId, fallback to generated UUID for safety
  const messageId = payload.messageId || crypto.randomUUID();

  // SECURITY: Sender identity verification — must be the very first
  // check. The authenticated WS user must equal `senderUserId` in
  // the payload, otherwise a malicious user could spoof group
  // messages on behalf of someone else.
  if (senderUserId !== sender.getUserId()) {
    sender.send({
      type: 'error',
      payload: { code: 'SENDER_MISMATCH', message: 'Sender identity mismatch' },
      timestamp: Date.now(),
      id: crypto.randomUUID(),
    });
    return;
  }

  console.info(`[GroupMessage] Received from ${senderUserId} in chat ${chatId}`);

  // Log incoming group file message
  const hasAttachmentFiles = attachments && attachments.length > 0;
  console.info(`[FILE-BACKEND] Received group_message:`, {
    chatId,
    senderId: senderUserId,
    hasAttachments: hasAttachmentFiles,
    attachmentCount: attachments?.length || 0,
    contentLength: content.length,
    messageId,
    timestamp: Date.now(),
  });

  try {
    // ========== MESSAGE SIZE VALIDATION ==========
    // Calculate payload size from content (base64 encoded encrypted message)
    const payloadSize = getMessageSize(content);

    // Check max message size
    if (payloadSize > FILE_RATE_LIMITS.maxPayloadSize) {
      const errorDetails: PayloadSizeErrorDetails = {
        code: 'PAYLOAD_TOO_LARGE',
        actualSize: payloadSize,
        maxSize: FILE_RATE_LIMITS.maxPayloadSize
      };
      sender.send({
        type: 'error',
        payload: {
          code: 'PAYLOAD_TOO_LARGE',
          message: `Message payload too large: ${formatBytes(payloadSize)} exceeds maximum ${formatBytes(FILE_RATE_LIMITS.maxPayloadSize)}`,
          details: errorDetails
        },
        timestamp: Date.now(),
        id: crypto.randomUUID()
      });
      return;
    }

    // Check file rate limits for messages with attachments
    if (hasAttachments(attachments)) {
      const rateLimitCheck = await checkFileRateLimit(senderUserId, payloadSize);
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

    // Verify sender is a member of the group
    const chatUser = await prisma.chatUser.findFirst({
      where: {
        chatId,
        userId: senderUserId
      }
    });

    if (!chatUser) {
      console.warn(`[GroupMessage] Sender ${senderUserId} is not a member of chat ${chatId}`);
      return;
    }

    // SECURITY (audit rec. P1-2): bind streamed media objects to this
    // group chat so participants can download them later.
    await linkMediaForChat(attachments, chatId, senderUserId);

    // Get all chat members with their devices.
    // GV2 (feature 2026-12-23): PENDING members receive nothing until
    // they accept the invite.
    const chatMembers = await prisma.chatUser.findMany({
      where: { chatId, status: 'ACTIVE' },
      select: { userId: true }
    });

    // Get all devices of all members from DB
    const memberUserIds = chatMembers.map(m => m.userId);
    const allMemberDevices = await prisma.device.findMany({
      where: {
        userId: { in: memberUserIds },
        isActive: true
      },
      select: { deviceId: true, userId: true, signalDeviceId: true }
    });

    // First, increment unreadCount and get values BEFORE sending messages
    const memberUnreadCounts = new Map<string, number>();
    
    for (const member of chatMembers) {
      if (member.userId === senderUserId) continue; // Skip sender
      
      // Get all devices of this member
      const memberDevices = allMemberDevices.filter(d => d.userId === member.userId);
      const memberOnlineDeviceIds = new Set<string>();
      
      for (const client of manager.getClientsByUserId(member.userId)) {
        if (client.isOpen()) {
          memberOnlineDeviceIds.add(client.getDeviceId());
        }
      }
      
      // Check if member has any online devices
      const hasOnlineDevice = memberDevices.some(d => memberOnlineDeviceIds.has(d.deviceId));
      
      // Always increment unreadCount - frontend handles active chat locally
      await prisma.chatUser.updateMany({
        where: {
          chatId,
          userId: member.userId
        },
        data: {
          unreadCount: { increment: 1 }
        }
      });
      console.info(`[GroupMessage] Incremented unreadCount for member ${member.userId} (online: ${hasOnlineDevice})`);
      
      // Get new unreadCount value for this member
      const updatedChatUser = await prisma.chatUser.findUnique({
        where: {
          chatId_userId: { chatId, userId: member.userId }
        },
        select: { unreadCount: true }
      });
      memberUnreadCounts.set(member.userId, updatedChatUser?.unreadCount ?? 1);
    }

    // Now send to all online members (except sender's current device)
    const senderDeviceId = sender.getSignalDeviceId();

    const onlineDeviceIds = new Set<string>();

    for (const member of chatMembers) {
      // Get all devices of this member
      const memberClients = manager.getClientsByUserId(member.userId);
      for (const client of memberClients) {
        // Skip sender's current device (compare signal device IDs)
        if (member.userId === senderUserId && client.getSignalDeviceId() === senderDeviceId) {
          continue;
        }
        if (client.isOpen()) {
          // Get unreadCount for this member (0 for sender, actual count for others)
          const unreadCount = member.userId === senderUserId ? 0 : (memberUnreadCounts.get(member.userId) ?? 1);
          client.send({
            type: 'group_message',
            payload: {
              chatId,
              content,
              senderUserId,
              senderDeviceId,
              messageId,
              timestamp: Date.now(),
              senderKeyId,
              replyTo,
              attachments,
              senderKeyDistribution,
              unreadCount,
              metadata
            },
            timestamp: Date.now(),
            id: messageId
          });
          onlineDeviceIds.add(client.getDeviceId());
        }
      }
    }

    // Store messages for offline devices (multi-device support)
    // Include both:
    // 1. Other members' offline devices (standard pending messages)
    // 2. Sender's other offline devices (self-delivery for multi-device sync)
    const offlineOtherMemberDevices = allMemberDevices.filter(
      d => !onlineDeviceIds.has(d.deviceId) && d.userId !== senderUserId
    );
    
    // Get sender's other devices (for self-delivery)
    const senderDevices = allMemberDevices.filter(
      d => d.userId === senderUserId && !onlineDeviceIds.has(d.deviceId) && d.signalDeviceId !== senderDeviceId
    );
    
    const offlineDevices = [...offlineOtherMemberDevices, ...senderDevices];

    // Only save message to database if there are offline devices
    if (offlineDevices.length > 0) {
      console.info(`[GroupMessage] Saving message for ${offlineOtherMemberDevices.length} offline member device(s) and ${senderDevices.length} sender device(s)`);
      
      // Save only pending messages for offline devices (like in 1:1 pipeline)
      for (const device of offlineOtherMemberDevices) {
        await prisma.message.create({
          data: {
            id: `${messageId}-pending-${device.deviceId}`, // Use client-provided messageId
            chatId,
            authorId: senderUserId,
            content,
            type: 'TEXT',
             encrypted: true,
             metadata: {
               senderKeyId,
               senderDeviceId,
               messageType: 'sender_key',
               pendingDeviceId: device.deviceId,
               isGroupPending: true,
               senderKeyDistribution,
                 // Include all metadata fields (forwardedFrom, replyTo, etc.) directly
                 ...(metadata || {}),
                 // Ensure replyTo is present if provided (overwrites if already in metadata)
                 ...(replyTo ? { replyTo } : {})
             }
          }
        });
      }
      
      for (const device of senderDevices) {
        await prisma.message.create({
          data: {
            id: `${messageId}-pending-${device.deviceId}`, // Use client-provided messageId
            chatId,
            authorId: senderUserId,
            content,
            type: 'TEXT',
            encrypted: true,
            metadata: {
              senderKeyId,
              senderDeviceId,
              messageType: 'sender_key',
              pendingDeviceId: device.deviceId,
              isGroupPending: true,
               isSelfDelivery: true,
               senderKeyDistribution,
                 // Include all metadata fields (forwardedFrom, replyTo, etc.) directly
                 ...(metadata || {}),
                 // Ensure replyTo is present if provided (overwrites if already in metadata)
                 ...(replyTo ? { replyTo } : {})
             }
          }
        });
      }
    } else {
      console.info(`[GroupMessage] All devices online, not saving message to database`);
    }

    // Send acknowledgment to sender
    sender.send({
      type: 'group_message_ack',
      payload: {
        messageId,
        chatId,
        status: 'received'
      } as GroupMessageAckPayload,
      timestamp: Date.now(),
      id: crypto.randomUUID()
    });

  } catch (error) {
    console.error('[GroupMessage] Error handling group message:', error);
  }
}
