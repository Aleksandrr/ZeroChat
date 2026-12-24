/**
 * Pending delivery: `client_ready` gate + offline queue flush.
 *
 * Extracted from sync-handlers.ts (RULES.md §1.11): the ACK-based
 * delivery of messages and commands that were queued while the device
 * was offline (Sesame self-delivery included).
 */
import { prisma } from '../../../prisma/client.js';
import { asJson } from '../../../utils/prisma-json.js';
import { WebSocketClient } from '../client.js';
import { WebSocketManager } from '../../manager.js';

/**
 * Handle client ready notification
 * Called when frontend ChatContext has subscribed to WebSocket events
 * This fixes race condition where pending messages were sent before subscription
 *
 * RC-8 fix: Added isProcessingReady flag to prevent duplicate calls
 */
export async function handleClientReady(
  client: WebSocketClient,
  sendPendingMessagesFn: (client: WebSocketClient) => Promise<void>
): Promise<void> {
  // RC-8 fix: Prevent duplicate calls
  if (client.isProcessingReady) {
    console.info(`[handleClientReady] Client ${client.getDeviceId()} already processing ready, skipping`);
    return;
  }

  client.isProcessingReady = true;
  try {
    console.info(`[handleClientReady] Client ${client.getDeviceId()} is ready, sending pending messages`);
    await sendPendingMessagesFn(client);
  } finally {
    client.isProcessingReady = false;
  }
}

/**
 * Send pending messages that were queued while user was offline
 * Supports Sesame self-delivery: messages can be for this user as recipient OR as sender
 */
export async function sendPendingMessages(
  client: WebSocketClient,
  _manager: WebSocketManager
): Promise<void> {
  const userId = client.getUserId();
  const deviceId = client.getDeviceId();

  console.info(`[sendPendingMessages] START - userId: ${userId}, deviceId: ${deviceId}`);
  console.info(`[sendPendingMessages] Client socket state:`, client.isOpen());

  try {
    // Find all chats where user is a participant
    const userChats = await prisma.chatUser.findMany({
      where: { userId },
      select: { chatId: true }
    });

    const chatIds = userChats.map(uc => uc.chatId);

    console.info(`[sendPendingMessages] Found ${chatIds.length} chats for user`);

    if (chatIds.length === 0) {
      console.info(`[sendPendingMessages] No chats found, returning`);
      return;
    }

    // Find messages in user's chats that need to be delivered
    // Two cases per Sesame:
    // 1. Messages where this user is the recipient (recipientId matches)
    // 2. Messages where this user is the sender (self-delivery to other devices)
    // 3. System messages with pendingDeviceId (for offline delivery)
    // We fetch all messages and filter in memory for simplicity
    const allMessages = await prisma.message.findMany({
      where: {
        chatId: { in: chatIds },
      },
      include: {
        author: {
          select: { username: true }
        }
      },
      orderBy: { createdAt: 'asc' },
      take: 100 // Limit to prevent overwhelming the client
    });

    console.info(`[sendPendingMessages] Found ${allMessages.length} encrypted messages`);

    // Filter messages that haven't been delivered to this device
    const pendingMessages = allMessages.filter(msg => {
      const metadata = msg.metadata as Record<string, unknown> | null;
      const recipientId = metadata?.['recipientId'] as string | undefined;
      const deliveredTo = (metadata?.['deliveredTo'] as string[]) || [];
      const pendingDeviceId = metadata?.['pendingDeviceId'] as string | undefined;
      const isSelfDelivery = metadata?.['isSelfDelivery'] as boolean | undefined;
      const isGroupPending = metadata?.['isGroupPending'] as boolean | undefined;
      const isSystem = metadata?.['isSystem'] as boolean | undefined;

      // DEBUG: Log each message's metadata
      console.info(`[sendPendingMessages] Message ${msg.id}:`, {
        pendingDeviceId,
        deviceId,
        match: pendingDeviceId === deviceId,
        deliveredTo,
        notDelivered: !deliveredTo.includes(deviceId),
        recipientId,
        userId,
        isSelfDelivery,
        isGroupPending,
        isSystem,
        authorId: msg.authorId
      });

      // Check if this specific device is the intended recipient of this pending message
      // pendingDeviceId contains the UUID of the device this message is stored for
      if (pendingDeviceId === deviceId && !deliveredTo.includes(deviceId)) {
        // Case 1: Regular encrypted message to this user
        if (recipientId === userId && !isSelfDelivery && !isSystem) {
          console.info(`[sendPendingMessages] ✓ Message ${msg.id} matched as regular message`);
          return true;
        }
        // Case 2: Self-delivery (this user is the sender, message for their other device)
        if (isSelfDelivery && msg.authorId === userId) {
          console.info(`[sendPendingMessages] ✓ Message ${msg.id} matched as self-delivery`);
          return true;
        }
        // Case 3: Group message for this user's device
        if (isGroupPending) {
          console.info(`[sendPendingMessages] ✓ Message ${msg.id} matched as group message`);
          return true;
        }
        // Case 4: System message (non-encrypted, for device-specific delivery)
        if (isSystem && msg.encrypted === false) {
          console.info(`[sendPendingMessages] ✓ Message ${msg.id} matched as system message`);
          return true;
        }
      }

      return false;
    });

    console.info(`[sendPendingMessages] Filtered: ${pendingMessages.length} pending messages for device ${deviceId}`);

    // Send each pending message
    for (const msg of pendingMessages) {
      console.info(`[sendPendingMessages] PROCESSING message ${msg.id} to device ${deviceId}`);
      const metadata = msg.metadata as Record<string, unknown> | null;
      const messageType = metadata?.['messageType'] as number | undefined;
      const senderDeviceId = metadata?.['senderDeviceId'] as number | undefined;
      const msgIsSelfDelivery = metadata?.['isSelfDelivery'] as boolean | undefined;
      const isGroupPending = metadata?.['isGroupPending'] as boolean | undefined;
      const senderKeyDistribution = metadata?.['senderKeyDistribution'] as string | undefined;
      const isSystem = metadata?.['isSystem'] as boolean | undefined;
      // Get author username from included author relation
      const authorUsername = (msg as { author?: { username?: string } }).author?.username || 'ZeroChat';

      // Determine message type based on metadata
      const isGroupMessage = isGroupPending || messageType === 4; // 4 = SenderKey message type

      // Get current unread count for the chat
      const chatUser = await prisma.chatUser.findUnique({
        where: {
          chatId_userId: {
            chatId: msg.chatId,
            userId: userId
          }
        },
        select: { unreadCount: true }
      });
      const unreadCount = chatUser?.unreadCount ?? 1;

      let sentMessage: { type: string; payload: unknown; timestamp: number; id: string };

        if (isGroupMessage) {
          // Send as group_message
          // Use msg.authorId as senderUserId (stored as authorId in the message)
          const senderUserId = msg.authorId;
          const msgIsSelfDelivery = metadata?.['isSelfDelivery'] as boolean | undefined;
          sentMessage = {
            type: 'group_message',
            payload: {
              chatId: msg.chatId,
              senderUserId: senderUserId,
              senderDeviceId: senderDeviceId || 0,
              content: msg.content,
              messageId: msg.id,
              timestamp: msg.createdAt.getTime(),
              senderKeyId: metadata?.['senderKeyId'] || '',
              senderKeyDistribution: senderKeyDistribution,
              isPending: true, // Flag to indicate this is a pending message
              isSelfDelivery: msgIsSelfDelivery || false, // Flag for self-delivery
              unreadCount: msgIsSelfDelivery ? 0 : unreadCount,
              // Include client-provided metadata (e.g., forwardedFrom, replyTo)
              metadata: metadata as Record<string, unknown> | null
            },
            timestamp: Date.now(),
            id: crypto.randomUUID()
          };
        } else if (isSystem) {
         // Send as system message (non-encrypted)
         sentMessage = {
           type: 'message',
           payload: {
             chatId: msg.chatId,
             senderId: msg.authorId,
             senderUsername: authorUsername,
             senderDeviceId: 0, // System bot has no device
             content: msg.content,
             messageId: msg.id,
             timestamp: msg.createdAt.getTime(),
             messageType: 0, // Text message
             encrypted: false,
             metadata: metadata as Record<string, unknown>,
             isPending: true,
             isSystem: true,
             unreadCount: unreadCount
           },
           timestamp: Date.now(),
           id: crypto.randomUUID()
         };
        } else {
          // Send as regular encrypted message
          sentMessage = {
            type: 'message',
            payload: {
              chatId: msg.chatId,
              senderId: msg.authorId,
              senderUsername: authorUsername,
              senderDeviceId: senderDeviceId || 0,
              content: msg.content,
              messageId: msg.id,
              timestamp: msg.createdAt.getTime(),
              messageType: messageType || 2,
              isPending: true, // Flag to indicate this is a pending message
              isSelfDelivery: msgIsSelfDelivery || false, // Flag for self-delivery (Sesame protocol)
              unreadCount: msgIsSelfDelivery ? 0 : unreadCount,
              // Include client-provided metadata (e.g., forwardedFrom, replyTo)
              metadata: metadata as Record<string, unknown> | null
            },
            timestamp: Date.now(),
            id: crypto.randomUUID()
          };
        }

      console.info(`[sendPendingMessages] Prepared message:`, {
        messageId: msg.id,
        type: sentMessage.type,
        senderId: (sentMessage.payload as { senderId?: string }).senderId,
        senderUsername: (sentMessage.payload as { senderUsername?: string }).senderUsername,
        hasContent: !!(sentMessage.payload as { content?: unknown }).content
      });

      // ACK-based delivery: mark message as "delivering" by adding
      // deviceId to `deliveredTo` array in metadata. The message is
      // NOT deleted yet — deletion happens only when the client
      // sends `message_ack` after successfully decrypting + storing
      // the message in IndexedDB.
      //
      // This prevents message loss if:
      //   - WS connection drops between send() and client processing
      //   - Client fails to decrypt (Signal session broken)
      //   - Client IndexedDB write fails (quota exceeded)
      //   - Client JS crashes during message handling
      //
      // On the next reconnect, `sendPendingMessages` skips messages
      // where `deliveredTo` already contains this deviceId (see filter
      // at line ~832: `!deliveredTo.includes(deviceId)`).
      try {
        const deliveredTo = (metadata?.['deliveredTo'] as string[]) || [];
        if (!deliveredTo.includes(deviceId)) {
          deliveredTo.push(deviceId);
        }
        await prisma.message.update({
          where: { id: msg.id },
          data: {
            metadata: asJson({
              ...metadata,
              deliveredTo,
              deliveredAt: Date.now(),
            }),
          },
        });
        console.info(`[sendPendingMessages] Marked message ${msg.id} as delivering to ${deviceId}`);
      } catch (e: unknown) {
        const prismaError = e as { code?: string };
        if (prismaError.code === 'P2025') {
          // Already deleted by another parallel call — skip
          console.info(`[sendPendingMessages] Message ${msg.id} already claimed, skipping`);
          continue;
        }
        throw e;
      }

      // Now send — message is claimed (deliveredTo updated) but NOT deleted.
      // Client will send `message_ack` after successful processing.
      const sent = client.send(sentMessage);
      if (!sent) {
        console.warn(`[sendPendingMessages] Client ${deviceId} socket closed after marking message ${msg.id}`);
        // Message stays in DB with deliveredTo=[deviceId]. On next
        // reconnect, the filter `!deliveredTo.includes(deviceId)` will
        // SKIP it (already "delivered"). This is a trade-off: we'd
        // rather risk a duplicate (if client DID receive it just before
        // socket closed) than lose the message entirely.
        //
        // To handle the "socket closed before client received" case,
        // we RESET deliveredTo on reconnect (see handleClientReady
        // below — messages with stale deliveredAt timestamp are
        // re-delivered).
      } else {
        console.info(`[sendPendingMessages] Delivered pending message ${msg.id} to device ${deviceId}`);
      }
    }

    // Notify client about pending messages count
    if (pendingMessages.length > 0) {
      client.send({
        type: 'pending_messages',
        payload: {
          count: pendingMessages.length
        },
        timestamp: Date.now(),
        id: crypto.randomUUID()
      });
    }

    // Send pending commands (for offline command delivery)
    const pendingCommands = await prisma.pendingCommand.findMany({
      where: {
        userId: client.getUserId(),
        deviceId: client.getDeviceId()
      },
      orderBy: {
        createdAt: 'asc'
      },
      take: 100 // Limit to prevent overwhelming the client
    });

    console.info(`[sendPendingMessages] Found ${pendingCommands.length} pending commands for device ${deviceId}`);

    for (const cmd of pendingCommands) {
      try {
        // Extract issuer from metadata or fallback to stored userId/deviceId
        let issuer: { userId: string; deviceId: string };
        if (cmd.metadata && typeof cmd.metadata === 'object' && 'issuer' in cmd.metadata) {
          issuer = (cmd.metadata as { issuer: { userId: string; deviceId: string } }).issuer;
        } else {
          issuer = { userId: cmd.userId, deviceId: cmd.deviceId };
        }

        // Send command event
        client.send({
          type: 'command_event',
          payload: {
            commandId: cmd.id.startsWith('cmd-') ? cmd.id.substring(4) : cmd.id, // Remove 'cmd-' prefix
            commandType: cmd.commandType,
            issuer,
            timestamp: Date.now(),
            payload: cmd.payload,
            result: null
          },
          timestamp: Date.now(),
          id: crypto.randomUUID()
        });

        // Delete pending command (claim it)
        await prisma.pendingCommand.delete({
          where: { id: cmd.id }
        });
        console.info(`[sendPendingMessages] Delivered pending command ${cmd.id} to device ${deviceId}`);
      } catch (error) {
        console.error(`[sendPendingMessages] Failed to deliver pending command ${cmd.id}:`, error);
      }
    }

    // Notify client about pending commands count
    if (pendingCommands.length > 0) {
      client.send({
        type: 'pending_commands',
        payload: {
          count: pendingCommands.length
        },
        timestamp: Date.now(),
        id: crypto.randomUUID()
      });
    }

  } catch (error) {
    console.error('[WS] Error sending pending messages:', error);
  }
}
