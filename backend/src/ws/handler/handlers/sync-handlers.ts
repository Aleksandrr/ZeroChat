import { prisma } from '../../../prisma/client.js';
import type {
  SessionSyncPayload,
  SyncRequestPayload,
  SyncHistoryPayload,
  SyncAckPayload,
} from '../../types.js';
import { WebSocketClient } from '../client.js';
import { WebSocketManager } from '../../manager.js';

// Decomposed (RULES.md §1.11) from the original 1263-line module:
//   - device-presence.ts   — device_online handling/notifications
//   - pending-delivery.ts  — client ready + pending message/command flush
//   - message-ack.ts       — message_ack + stale delivery reset
// This file keeps the two-phase history-sync handlers.

/**
 * Handle session sync notification
 * When a client notifies about session state change, forward to recipient
 *
 * SECURITY: The authenticated WS sender and `payload.userId` (the
 * sync target) must share at least one chat. Otherwise a malicious
 * user could send arbitrary session_sync notifications to any user
 * they know the ID of, even with whom they have no conversation.
 */
export async function handleSessionSync(
  payload: SessionSyncPayload,
  sender: WebSocketClient,
  manager: WebSocketManager
): Promise<void> {
  console.info(`[SessionSync] Received session_sync from ${sender.getUserId()}: ${payload.reason}`);

  // Sender identity verification — sender and target must have a
  // shared chat. We pick any chat that contains the target user
  // AND has the sender as a participant.
  const senderUserId = sender.getUserId();
  let hasSharedChat: boolean;
  try {
    const shared = await prisma.chatUser.findFirst({
      where: {
        userId: payload.userId,
        chat: { chatUsers: { some: { userId: senderUserId } } },
      },
      select: { userId: true },
    });
    hasSharedChat = !!shared;
  } catch (err) {
    console.error('[SessionSync] Failed to verify shared chat:', err);
    // On DB errors, fail closed — don't forward.
    hasSharedChat = false;
  }

  if (!hasSharedChat) {
    console.warn(
      `[SessionSync] Sender ${senderUserId} has no shared chat with target ${payload.userId} — dropping`,
    );
    sender.send({
      type: 'error',
      payload: { code: 'SENDER_MISMATCH', message: 'Sender identity mismatch' },
      timestamp: Date.now(),
      id: crypto.randomUUID(),
    });
    return;
  }

  // Find recipient and forward session sync
  const recipientClient = manager.getClientByUserId(payload.userId);

  if (recipientClient) {
    recipientClient.send({
      type: 'session_sync',
      payload,
      timestamp: Date.now(),
      id: crypto.randomUUID()
    });
    console.info(`[SessionSync] Forwarded session_sync to ${payload.userId}`);
  } else {
    console.info(`[SessionSync] Recipient ${payload.userId} not online, session sync will be handled on next connection`);
  }

  // Acknowledge receipt
  sender.send({
    type: 'session_sync_ack',
    success: true,
    timestamp: Date.now()
  });
}

/**
 * Handle sync request from a new device
 * New device requests history from active devices of the same user
 * Server routes the request to online devices, stores for offline devices
 *
 * Two-phase sync: If targetDeviceId is specified, only route to that specific device
 */
export async function handleSyncRequest(
  payload: SyncRequestPayload,
  client: WebSocketClient,
  manager: WebSocketManager
): Promise<void> {
  const userId = client.getUserId();
  const requestingDeviceId = payload.requestingDeviceId;
  // Optional two-phase sync hint; not present on every SyncRequestPayload.
  const targetDeviceId = (payload as { targetDeviceId?: string | undefined }).targetDeviceId;

  console.info('[SyncRequest] Received from:', requestingDeviceId, 'target:', targetDeviceId || 'all');

  try {
    // Verify the requesting device belongs to this user
    const device = await prisma.device.findFirst({
      where: {
        deviceId: requestingDeviceId,
        userId,
        isActive: true
      }
    });

    if (!device) {
      client.send({
        type: 'error',
        payload: { code: 403, message: 'Device not authorized for sync' },
        timestamp: Date.now(),
        id: crypto.randomUUID()
      });
      return;
    }

    // Get Signal device ID for the requesting device
    const requestingSignalDeviceId = device.signalDeviceId;

    // Two-phase sync: If targetDeviceId is specified, only route to that device
    if (targetDeviceId) {
      const targetClient = manager.getClientsByUserId(userId)
        .find(c => c.getDeviceId() === targetDeviceId);

      if (targetClient) {
        console.info('[SyncRequest] Forwarding to specific target device:', targetDeviceId);
        targetClient.send({
          type: 'sync_request',
          payload: {
            requestingDeviceId,
            requestingSignalDeviceId,
            vectorClock: payload.vectorClock,
            requestingDeviceName: device.name || 'New Device'
          },
          timestamp: Date.now(),
          id: crypto.randomUUID()
        });

        // Acknowledge the sync request
        client.send({
          type: 'sync_request_ack',
          payload: {
            status: 'forwarded',
            onlineDevicesCount: 1,
            offlineDevicesCount: 0,
            targetDeviceId
          },
          timestamp: Date.now(),
          id: crypto.randomUUID()
        });
      } else {
        console.info('[SyncRequest] Target device not online:', targetDeviceId);
        client.send({
          type: 'sync_response',
          payload: {
            status: 'target_offline',
            message: 'Target device is not online'
          },
          timestamp: Date.now(),
          id: crypto.randomUUID()
        });
      }
      return;
    }

    // Legacy mode: Get all other devices of this user
    const otherDevices = await prisma.device.findMany({
      where: {
        userId,
        isActive: true,
        deviceId: { not: requestingDeviceId }
      },
      select: { deviceId: true, name: true }
    });

    if (otherDevices.length === 0) {
      client.send({
        type: 'sync_response',
        payload: {
          status: 'no_devices',
          message: 'No other devices available for sync'
        },
        timestamp: Date.now(),
        id: crypto.randomUUID()
      });
      return;
    }

    // Find online devices (excluding the requesting device)
    const onlineDevices = manager.getClientsByUserId(userId)
      .filter(c => c.getDeviceId() !== requestingDeviceId);

    // Forward sync request to all online devices
    for (const onlineClient of onlineDevices) {
      onlineClient.send({
        type: 'sync_request',
        payload: {
          requestingDeviceId,
          requestingSignalDeviceId,
          vectorClock: payload.vectorClock,
          requestingDeviceName: device.name || 'New Device'
        },
        timestamp: Date.now(),
        id: crypto.randomUUID()
      });
    }

    // Store sync request for offline devices
    const offlineDeviceIds = otherDevices
      .filter(d => !onlineDevices.some(c => c.getDeviceId() === d.deviceId))
      .map(d => d.deviceId);

    if (offlineDeviceIds.length > 0) {
      // Store as a special sync event that will be processed when device comes online
      await prisma.syncEvent.createMany({
        data: offlineDeviceIds.map(deviceId => ({
          userId,
          deviceId: requestingDeviceId,  // Who is requesting
          seq: 0,
          entity: 'sync_request',
          entityId: requestingDeviceId,
          op: 'sync_request',
          version: 0,
          payloadCiphertext: JSON.stringify({
            requestingDeviceId,
            vectorClock: payload.vectorClock,
            targetDeviceId: deviceId
          })
        }))
      });
    }

    // Acknowledge the sync request
    client.send({
      type: 'sync_request_ack',
      payload: {
        status: 'forwarded',
        onlineDevicesCount: onlineDevices.length,
        offlineDevicesCount: offlineDeviceIds.length
      },
      timestamp: Date.now(),
      id: crypto.randomUUID()
    });

  } catch (error) {
    console.error('[SyncRequest] Error handling sync request:', error);
    client.send({
      type: 'error',
      payload: { code: 500, message: 'Failed to process sync request' },
      timestamp: Date.now(),
      id: crypto.randomUUID()
    });
  }
}

/**
 * Handle sync history response from an active device
 * Active device sends encrypted history to the requesting device
 * Server only routes the encrypted envelope (zero-knowledge)
 */
export async function handleSyncHistory(
  payload: SyncHistoryPayload,
  sender: WebSocketClient,
  manager: WebSocketManager
): Promise<void> {
  const senderUserId = sender.getUserId();
  const senderDeviceId = payload.senderDeviceId;
  const targetDeviceId = payload.targetDeviceId;

  console.info(`[SyncHistory] Device ${senderDeviceId} sends history to ${targetDeviceId}`);
  console.info(`[SyncHistory] Encrypted payload size: ${payload.encryptedHistory?.length || 0} bytes`);

  try {
    // Verify sender owns this device
    const senderDevice = await prisma.device.findFirst({
      where: {
        deviceId: senderDeviceId,
        userId: senderUserId,
        isActive: true
      }
    });

    if (!senderDevice) {
      sender.send({
        type: 'error',
        payload: { code: 403, message: 'Device not authorized' },
        timestamp: Date.now(),
        id: crypto.randomUUID()
      });
      return;
    }

    // Verify target device belongs to same user
    const targetDevice = await prisma.device.findFirst({
      where: {
        deviceId: targetDeviceId,
        userId: senderUserId,
        isActive: true
      }
    });

    if (!targetDevice) {
      sender.send({
        type: 'error',
        payload: { code: 404, message: 'Target device not found' },
        timestamp: Date.now(),
        id: crypto.randomUUID()
      });
      return;
    }

    // Find target device client (if online)
    const targetClient = manager.getClient(targetDeviceId);

    if (targetClient && targetClient.isOpen()) {
      // Target is online - forward the encrypted history
      targetClient.send({
        type: 'sync_history',
        payload: {
          senderDeviceId,
          senderSignalDeviceId: payload.senderSignalDeviceId || senderDevice.signalDeviceId,
          senderDeviceName: senderDevice.name || 'Device',
          encryptedHistory: payload.encryptedHistory,
          vectorClock: payload.vectorClock
        },
        timestamp: Date.now(),
        id: crypto.randomUUID()
      });

      // Acknowledge to sender
      sender.send({
        type: 'sync_history_ack',
        payload: {
          targetDeviceId,
          status: 'delivered'
        },
        timestamp: Date.now(),
        id: crypto.randomUUID()
      });
    } else {
      // Target is offline - store for later delivery
      await prisma.syncEvent.create({
        data: {
          userId: senderUserId,
          deviceId: senderDeviceId,
          seq: Math.floor(Date.now() / 1000), // Use timestamp in seconds as sequence for sync history
          entity: 'sync_history',
          entityId: targetDeviceId,
          op: 'sync_history',
          version: 0,
          payloadCiphertext: JSON.stringify({
            senderDeviceId,
            encryptedHistory: payload.encryptedHistory,
            vectorClock: payload.vectorClock
          })
        }
      });

      // Acknowledge to sender
      sender.send({
        type: 'sync_history_ack',
        payload: {
          targetDeviceId,
          status: 'stored'
        },
        timestamp: Date.now(),
        id: crypto.randomUUID()
      });
    }

  } catch (error) {
    console.error('[SyncHistory] Error handling sync history:', error);
    sender.send({
      type: 'error',
      payload: { code: 500, message: 'Failed to process sync history' },
      timestamp: Date.now(),
      id: crypto.randomUUID()
    });
  }
}

/**
 * Handle sync acknowledgment from receiving device
 * Confirms successful receipt and application of history
 */
export async function handleSyncAck(
  payload: SyncAckPayload,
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

    // Delete delivered sync events (sync history stored for this device)
    await prisma.syncEvent.deleteMany({
      where: {
        userId,
        entityId: deviceId,
        op: 'sync_history'
      }
    });

    // Delete sync requests from this device
    await prisma.syncEvent.deleteMany({
      where: {
        userId,
        deviceId,
        op: 'sync_request'
      }
    });

    // Notify other devices that sync completed
    const otherDevices = manager.getClientsByUserId(userId)
      .filter(c => c.getDeviceId() !== deviceId);

    for (const otherClient of otherDevices) {
      otherClient.send({
        type: 'sync_complete',
        payload: {
          deviceId,
          vectorClock: payload.newVectorClock
        },
        timestamp: Date.now(),
        id: crypto.randomUUID()
      });
    }

    // Acknowledge
    client.send({
      type: 'sync_ack_ack',
      payload: { status: 'confirmed' },
      timestamp: Date.now(),
      id: crypto.randomUUID()
    });

  } catch (error) {
    console.error('[SyncAck] Error handling sync ack:', error);
  }
}
