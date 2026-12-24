/**
 * Device presence: `device_online` handling and notifications.
 *
 * Extracted from sync-handlers.ts (RULES.md §1.11): everything that
 * reacts to a device of the same user coming online — including
 * replaying pending sync requests/history stored while it was away.
 */
import { prisma } from '../../../prisma/client.js';
import { asJson } from '../../../utils/prisma-json.js';
import { Prisma } from '@prisma/client';
import type { DeviceOnlinePayload } from '../../types.js';
import { WebSocketClient } from '../client.js';
import { WebSocketManager } from '../../manager.js';

/**
 * Handle device online notification
 * Notifies other devices about new device coming online
 * Also checks for pending sync requests
 */
export async function handleDeviceOnline(
  payload: DeviceOnlinePayload,
  client: WebSocketClient,
  manager: WebSocketManager
): Promise<void> {
  const userId = client.getUserId();
  const deviceId = payload.deviceId;

  try {
    // Verify device belongs to this user
    const device = await prisma.device.findFirst({
      where: {
        deviceId,
        userId,
        isActive: true
      }
    });

    if (!device) {
      return;
    }

    // Notify other devices about this device coming online
    const otherDevices = manager.getClientsByUserId(userId)
      .filter(c => c.getDeviceId() !== deviceId);

    for (const otherClient of otherDevices) {
      otherClient.send({
        type: 'device_online',
        payload: {
          userId,
          deviceId,
          signalDeviceId: device.signalDeviceId,
          deviceName: device.name || 'Device'
        },
        timestamp: Date.now(),
        id: crypto.randomUUID()
      });
    }

    // Check for pending sync requests for this device
    const pendingSyncRequests = await prisma.syncEvent.findMany({
      where: {
        userId,
        entityId: deviceId,
        op: 'sync_request'
      }
    });

    if (pendingSyncRequests.length > 0) {
      // Notify this device about pending sync requests
      for (const request of pendingSyncRequests) {
        const requestData = JSON.parse(request.payloadCiphertext);
        client.send({
          type: 'sync_request',
          payload: {
            requestingDeviceId: requestData.requestingDeviceId,
            vectorClock: requestData.vectorClock
          },
          timestamp: Date.now(),
          id: crypto.randomUUID()
        });
      }
    }

    // Check for pending sync history for this device
    const pendingSyncHistory = await prisma.syncEvent.findMany({
      where: {
        userId,
        entityId: deviceId,
        op: 'sync_history'
      }
    });

    if (pendingSyncHistory.length > 0) {
      for (const history of pendingSyncHistory) {
        const historyData = JSON.parse(history.payloadCiphertext);
        client.send({
          type: 'sync_history',
          payload: {
            senderDeviceId: historyData.senderDeviceId,
            encryptedHistory: historyData.encryptedHistory,
            vectorClock: historyData.vectorClock
          },
          timestamp: Date.now(),
          id: crypto.randomUUID()
        });
      }
    }

    // Check for pending messages for this device
    // Pending messages are stored with encrypted=true and metadata.pendingDeviceId
    const pendingMessages = await prisma.message.findMany({
      where: {
        encrypted: true,
        metadata: {
          not: Prisma.JsonNull
        }
      },
      orderBy: { createdAt: 'asc' }
    });

    // Filter messages that have pendingDeviceId matching this device
    const messagesForThisDevice = pendingMessages.filter(msg => {
      const metadata = msg.metadata as Record<string, unknown> | null;
      return metadata && metadata['pendingDeviceId'] === deviceId;
    });

    if (messagesForThisDevice.length > 0) {
      console.info(`[DeviceOnline] Found ${messagesForThisDevice.length} pending messages for device ${deviceId}`);
      
      for (const message of pendingMessages) {
        const metadata = message.metadata as Record<string, unknown>;
        // FIX: recipientDeviceId is stored as a number (see
        // multi-device-handlers.ts:345 where `encryptedMsg.deviceId` is
        // a number), not a string. Cast correctly and silence the
        // unused-var warning by prefixing with underscore.
        const _recipientDeviceId = metadata['recipientDeviceId'] as number;
        void _recipientDeviceId;
        const senderDeviceId = metadata['senderDeviceId'] as number;
        const originalMessageId = metadata['originalMessageId'] as string;
        const isSelfDelivery = metadata['isSelfDelivery'] as boolean;
        
        // Send the pending message to the device
        client.send({
          type: 'message',
          payload: {
            chatId: message.chatId,
            senderId: message.authorId,
            senderUsername: '', // Will be resolved by frontend
            senderDeviceId: senderDeviceId,
            content: message.content,
            messageId: originalMessageId,
            timestamp: message.createdAt.getTime(),
            messageType: metadata['messageType'] as number,
            replyTo: metadata['replyTo'],
            attachments: metadata['attachments'],
            unreadCount: 1,
            isSelfDelivery: isSelfDelivery,
            isPending: true,
            metadata: metadata
          },
          timestamp: Date.now(),
          id: crypto.randomUUID()
        });
        
        console.info(`[DeviceOnline] Sent pending message ${originalMessageId} to device ${deviceId}`);
      }
      
      // ACK-based: mark as delivering (NOT delete). Client will send message_ack.
      // Mirrors the logic in `sendPendingMessages` (see ~line 969) so that
      // pending messages are only removed once the client confirms receipt
      // via `message_ack` after successful decrypt + IndexedDB write.
      for (const message of messagesForThisDevice) {
        const metadata = message.metadata as Record<string, unknown>;
        const deliveredTo = (metadata['deliveredTo'] as string[]) || [];
        if (!deliveredTo.includes(deviceId)) {
          deliveredTo.push(deviceId);
        }
        try {
          await prisma.message.update({
            where: { id: message.id },
            data: {
              metadata: asJson({
                ...metadata,
                deliveredTo,
                deliveredAt: Date.now(),
              }),
            },
          });
        } catch (e) {
          const prismaError = e as { code?: string };
          if (prismaError.code === 'P2025') continue; // already deleted
          throw e;
        }
      }

      console.info(`[DeviceOnline] Marked ${messagesForThisDevice.length} pending messages as delivering to device ${deviceId} (awaiting message_ack)`);
    }

  } catch (error) {
    console.error('[DeviceOnline] Error handling device online:', error);
  }
}

/**
 * Notify other devices when a device comes online
 * Called automatically from handleConnection
 */
export async function notifyDeviceOnline(
  client: WebSocketClient,
  manager: WebSocketManager
): Promise<void> {
  const userId = client.getUserId();
  const deviceId = client.getDeviceId();
  const signalDeviceId = client.getSignalDeviceId();

  try {
    // Get device info
    const device = await prisma.device.findFirst({
      where: {
        deviceId,
        userId,
        isActive: true
      }
    });

    if (!device) {
      return;
    }

    // Notify other devices of the same user
    const otherDevices = manager.getClientsByUserId(userId)
      .filter(c => c.getDeviceId() !== deviceId);

    for (const otherClient of otherDevices) {
      otherClient.send({
        type: 'device_online',
        payload: {
          userId,
          deviceId,
          signalDeviceId,
          deviceName: device.name || 'Device'
        },
        timestamp: Date.now(),
        id: crypto.randomUUID()
      });
    }

    // Check for pending sync requests FOR this device (other devices want history from it)
    const pendingRequestsForDevice = await prisma.syncEvent.findMany({
      where: {
        userId,
        entityId: deviceId,
        op: 'sync_request'
      }
    });

    if (pendingRequestsForDevice.length > 0) {
      for (const request of pendingRequestsForDevice) {
        const requestData = JSON.parse(request.payloadCiphertext);
        client.send({
          type: 'sync_request',
          payload: {
            requestingDeviceId: requestData.requestingDeviceId,
            vectorClock: requestData.vectorClock
          },
          timestamp: Date.now(),
          id: crypto.randomUUID()
        });
      }
    }

    // Check for pending sync history FOR this device (this device requested history)
    const pendingHistoryForDevice = await prisma.syncEvent.findMany({
      where: {
        userId,
        entityId: deviceId,
        op: 'sync_history'
      }
    });

    if (pendingHistoryForDevice.length > 0) {
      for (const history of pendingHistoryForDevice) {
        const historyData = JSON.parse(history.payloadCiphertext);
        client.send({
          type: 'sync_history',
          payload: {
            senderDeviceId: historyData.senderDeviceId,
            encryptedHistory: historyData.encryptedHistory,
            vectorClock: historyData.vectorClock
          },
          timestamp: Date.now(),
          id: crypto.randomUUID()
        });
      }
    }

  } catch (error) {
    console.error('[DeviceOnline] Error notifying device online:', error);
  }
}
