/**
 * Group key management: key update requests, own-device key sync and
 * SenderKey distribution to group members.
 * Extracted from group-handlers.ts (RULES.md §1.11).
 */
import { prisma } from '../../../prisma/client.js';
import { encryptAtRest } from '../../../utils/crypto-at-rest.js';
import type {
  GroupKeyUpdateRequestPayload,
  GroupKeyUpdatePayload,
  GroupSyncPayload,
  SenderKeyDistributionPayload,
} from '../../types.js';
import { WebSocketClient } from '../client.js';
import { WebSocketManager } from '../../manager.js';

/**
 * Handle group key update request
 * Triggered when member joins/leaves or admin changes
 */
export async function handleGroupKeyUpdate(
  payload: GroupKeyUpdateRequestPayload,
  sender: WebSocketClient,
  manager: WebSocketManager
): Promise<void> {
  const { chatId, requestingUserId, requestingDeviceId, reason } = payload;

  // SECURITY: Sender identity verification — must be the very first
  // check. The authenticated WS user must equal `requestingUserId`
  // in the payload, otherwise a malicious user could trigger a key
  // rotation on behalf of someone else.
  if (requestingUserId !== sender.getUserId()) {
    sender.send({
      type: 'error',
      payload: { code: 'SENDER_MISMATCH', message: 'Sender identity mismatch' },
      timestamp: Date.now(),
      id: crypto.randomUUID(),
    });
    return;
  }

  console.info(`[GroupKeyUpdate] Request from ${requestingUserId} in chat ${chatId}, reason: ${reason}`);

  try {
    // Verify sender is admin or the chat exists
    const chat = await prisma.chat.findUnique({
      where: { id: chatId },
      include: {
        chatUsers: {
          where: { userId: requestingUserId },
          select: { role: true }
        }
      }
    });

    if (!chat) {
      console.warn(`[GroupKeyUpdate] Chat ${chatId} not found`);
      return;
    }

    // Check if sender is admin for non-manual requests
    if (reason !== 'manual_request') {
      const senderRole = chat.chatUsers[0]?.role;
      if (senderRole !== 'ADMIN' && senderRole !== 'OWNER') {
        console.warn(`[GroupKeyUpdate] User ${requestingUserId} is not admin in chat ${chatId}`);
        return;
      }
    }

    // Get all chat members who need the update
    // GV2: sender-key fan-out targets only ACTIVE members.
    const chatMembers = await prisma.chatUser.findMany({
      where: { chatId, status: 'ACTIVE' },
      select: { userId: true }
    });

    // Notify all members to update their Sender Keys
    const keyUpdatePayload: GroupKeyUpdatePayload = {
      chatId,
      senderUserId: requestingUserId,
      senderDeviceId: requestingDeviceId,
      senderKeyId: crypto.randomUUID(), // New key ID
      senderKey: '', // Empty - clients will request actual key from sender
      reason: reason as 'member_joined' | 'member_left' | 'admin_changed'
    };

    for (const member of chatMembers) {
      // Get all devices of this member
      const memberClients = manager.getClientsByUserId(member.userId);
      for (const client of memberClients) {
        if (client.isOpen()) {
          client.send({
            type: 'group_key_update',
            payload: keyUpdatePayload,
            timestamp: Date.now(),
            id: crypto.randomUUID()
          });
        }
      }
    }

  } catch (error) {
    console.error('[GroupKeyUpdate] Error handling group key update:', error);
  }
}

/**
 * Handle group sync
 * Syncs Sender Keys between user's own devices
 */
export async function handleGroupSync(
  payload: GroupSyncPayload,
  sender: WebSocketClient,
  manager: WebSocketManager
): Promise<void> {
  const { chatId, senderUserId, senderKeyId, senderKey, senderKeySignature, signatureKeyPub, signatureKeyPriv } = payload;
  const userId = sender.getUserId();

  console.info(`[GroupSync] Sync for chat ${chatId} from device ${sender.getDeviceId()}`);

  try {
    // Verify the sender is the same user
    if (senderUserId !== userId) {
      console.warn(`[GroupSync] User mismatch: ${senderUserId} != ${userId}`);
      return;
    }

    // C4 (signature-key storage): The Sender Key signature mechanism
    // requires a signing keypair per (chat, device). When the client
    // provides one, we persist it (encrypting the private key at
    // rest). When neither is provided, we cannot verify Sender Key
    // signatures server-side — log a warning so operators can detect
    // clients that haven't been upgraded yet. We still store the
    // chainKey so message delivery works; signature verification is
    // the client's responsibility via the SKDM channel.
    if (!signatureKeyPub && !signatureKeyPriv) {
      console.warn(
        `[GroupSync] Missing signatureKeyPub/Priv for chat=${chatId} user=${senderUserId} device=${sender.getDeviceId()} — SenderKey signatures will not be verifiable server-side`,
      );
    }
    if (!senderKeySignature) {
      console.warn(
        `[GroupSync] Missing senderKeySignature for chat=${chatId} user=${senderUserId} device=${sender.getDeviceId()} — recipients cannot verify the chainKey`,
      );
    }

    const sigPubToStore = signatureKeyPub ?? '';
    const sigPrivToStore = signatureKeyPriv ?? '';

    // Save/update Sender Key in database
    await prisma.senderKeyDistribution.upsert({
      where: {
        chatId_senderUserId_deviceId: {
          chatId,
          senderUserId,
          deviceId: sender.getDeviceId()
        }
      },
      update: {
        chainKey: senderKey,
        // Only overwrite signing keys when the client provided fresh
        // ones — otherwise we'd wipe out a previously-stored pair on
        // a no-op sync.
        ...(signatureKeyPub !== undefined ? { signatureKeyPub: sigPubToStore } : {}),
        ...(signatureKeyPriv !== undefined ? { signatureKeyPriv: encryptAtRest(sigPrivToStore) } : {}),
        updatedAt: new Date()
      },
      create: {
        chatId,
        senderUserId,
        deviceId: sender.getDeviceId(),
        chainKey: senderKey,
        signatureKeyPub: sigPubToStore,
        signatureKeyPriv: encryptAtRest(sigPrivToStore)
      }
    });

    // Send to other devices of the same user
    const syncClients = manager.getClientsByUserId(userId)
      .filter(c => c.getDeviceId() !== sender.getDeviceId() && c.isOpen());

    for (const client of syncClients) {
      client.send({
        type: 'group_sync',
        payload: {
          chatId,
          senderUserId,
          senderKeyId,
          senderKey,
          senderKeySignature,
          // Forward signing keys to other devices so they can verify
          // Sender Key signatures without re-fetching from the server.
          ...(signatureKeyPub !== undefined ? { signatureKeyPub } : {}),
          ...(signatureKeyPriv !== undefined ? { signatureKeyPriv } : {}),
        },
        timestamp: Date.now(),
        id: crypto.randomUUID()
      });
    }

  } catch (error) {
    console.error('[GroupSync] Error handling group sync:', error);
  }
}

/**
 * Handle Sender Key distribution message
 * Distributes sender keys to group members
 */
export async function handleSenderKeyDistribution(
  payload: SenderKeyDistributionPayload,
  sender: WebSocketClient,
  manager: WebSocketManager
): Promise<void> {
  const {
    chatId,
    senderUserId,
    senderDeviceId,
    receiverUserId,
    receiverDeviceId,
    distributionId,
    message
  } = payload;
  const userId = sender.getUserId();

  console.info(`[SenderKeyDistribution] Received from ${senderUserId} for chat ${chatId}, receiver: ${receiverUserId}`);

  try {
    // Verify the sender
    if (senderUserId !== userId) {
      console.warn(`[SenderKeyDistribution] User mismatch: ${senderUserId} != ${userId}`);
      sender.send({
        type: 'error',
        payload: { code: 'SENDER_MISMATCH', message: 'Sender identity mismatch' },
        timestamp: Date.now(),
        id: crypto.randomUUID(),
      });
      return;
    }

    // SECURITY: Sender and receiver must BOTH be participants of chatId.
    // Otherwise a malicious user could use SenderKeyDistribution to
    // probe who is in chats they don't belong to, or to deliver
    // forged sender keys to arbitrary users.
    const [senderMembership, receiverMembership] = await Promise.all([
      prisma.chatUser.findUnique({
        where: { chatId_userId: { chatId, userId: senderUserId } },
        select: { userId: true },
      }),
      prisma.chatUser.findUnique({
        where: { chatId_userId: { chatId, userId: receiverUserId } },
        select: { userId: true },
      }),
    ]);
    if (!senderMembership || !receiverMembership) {
      console.warn(
        `[SenderKeyDistribution] Membership check failed — sender=${senderUserId} in chat=${chatId}: ${!!senderMembership}; receiver=${receiverUserId}: ${!!receiverMembership}`,
      );
      sender.send({
        type: 'error',
        payload: { code: 'SENDER_MISMATCH', message: 'Sender identity mismatch' },
        timestamp: Date.now(),
        id: crypto.randomUUID(),
      });
      return;
    }

    // Forward to the target receiver's devices
    const receiverClients = manager.getClientsByUserId(receiverUserId);
    for (const client of receiverClients) {
      if (client.isOpen()) {
        client.send({
          type: 'sender_key_distribution_message',
          payload: {
            chatId,
            senderUserId,
            senderDeviceId,
            receiverUserId,
            receiverDeviceId,
            distributionId,
            message
          },
          timestamp: Date.now(),
          id: crypto.randomUUID()
        });
      }
    }

  } catch (error) {
    console.error('[SenderKeyDistribution] Error handling sender key distribution:', error);
  }
}
