/**
 * Message acknowledgement: `message_ack` handling + stale delivery reset.
 *
 * Extracted from sync-handlers.ts (RULES.md §1.11): the ACK half of
 * the ACK-based offline delivery protocol.
 */
import { prisma } from '../../../prisma/client.js';
import { asJson } from '../../../utils/prisma-json.js';
import { Prisma } from '@prisma/client';
import { WebSocketClient } from '../client.js';
import { WebSocketManager } from '../../manager.js';

/**
 * Handle `message_ack` — client confirms successful receipt + processing
 * of a pending message. Server deletes the pending message from DB.
 *
 * ACK flow:
 *   1. Server sends pending message via WS, marks `deliveredTo=[deviceId]`
 *   2. Client receives, decrypts, stores in IndexedDB
 *   3. Client sends `message_ack { messageId }` back to server
 *   4. Server receives ACK → deletes pending message from DB
 *
 * If ACK never arrives (client crashed, WS dropped), the message stays
 * in DB with `deliveredTo=[deviceId]`. On next reconnect:
 *   - If `deliveredAt` is older than ACK_TIMEOUT_MS (5 min), reset
 *     `deliveredTo` and re-deliver (see `resetStaleDelivering` below).
 *   - If recent, skip (client likely already processed it, ACK was lost).
 *
 * SECURITY: Only the device that the message was addressed to
 * (`metadata.pendingDeviceId`) can ACK it. Verified via `sender.getDeviceId()`.
 */
const ACK_TIMEOUT_MS = 5 * 60 * 1000; // 5 minutes

export async function handleMessageAck(
  payload: { messageId?: string },
  sender: WebSocketClient,
  _manager: WebSocketManager
): Promise<void> {
  const { messageId } = payload;
  if (!messageId) {
    console.warn('[MessageAck] Missing messageId in payload');
    return;
  }

  const deviceId = sender.getDeviceId();
  const userId = sender.getUserId();

  try {
    // Find the pending message
    const message = await prisma.message.findUnique({
      where: { id: messageId },
      select: { id: true, metadata: true, authorId: true },
    });

    if (!message) {
      // Already deleted (duplicate ACK) — no-op
      console.info(`[MessageAck] Message ${messageId} not found (already ACKed or never existed)`);
      return;
    }

    const metadata = message.metadata as Record<string, unknown> | null;
    if (!metadata) {
      console.warn(`[MessageAck] Message ${messageId} has no metadata — deleting anyway`);
      await prisma.message.delete({ where: { id: messageId } });
      return;
    }

    // SECURITY: Only the device that the message was addressed to can ACK it
    const pendingDeviceId = metadata['pendingDeviceId'] as string | undefined;
    if (pendingDeviceId && pendingDeviceId !== deviceId) {
      console.warn(`[MessageAck] Device ${deviceId} tried to ACK message ${messageId} addressed to ${pendingDeviceId} — rejected`);
      return;
    }

    // Delete the pending message — client confirmed receipt
    await prisma.message.delete({ where: { id: messageId } });
    console.info(`[MessageAck] Deleted pending message ${messageId} (ACKed by device ${deviceId}, user ${userId})`);
  } catch (error) {
    const prismaError = error as { code?: string };
    if (prismaError.code === 'P2025') {
      // Already deleted — duplicate ACK, no-op
      console.info(`[MessageAck] Message ${messageId} already deleted (duplicate ACK)`);
      return;
    }
    console.error(`[MessageAck] Error processing ACK for ${messageId}:`, error);
  }
}

/**
 * Reset `deliveredTo` for messages that were marked as "delivering" but
 * never ACKed within ACK_TIMEOUT_MS. Called on each reconnect to ensure
 * stale delivering messages are re-delivered.
 *
 * This handles the case where:
 *   - Server sent message, marked deliveredTo=[deviceId]
 *   - Client never received it (WS dropped right after send)
 *   - Client reconnects
 *   - Without this reset, the message would be stuck forever
 *
 * Strategy: messages with `deliveredAt` older than ACK_TIMEOUT_MS get
 * their `deliveredTo` array cleared (removed deviceId), so they become
 * eligible for re-delivery on the next sendPendingMessages call.
 */
export async function resetStaleDelivering(deviceId: string): Promise<void> {
  const cutoff = Date.now() - ACK_TIMEOUT_MS;

  try {
    // Find messages where deliveredTo contains this deviceId AND
    // deliveredAt is older than cutoff
    const staleMessages = await prisma.message.findMany({
      where: {
        encrypted: true,
        metadata: { not: Prisma.JsonNull },
      },
      select: { id: true, metadata: true },
    });

    for (const msg of staleMessages) {
      const metadata = msg.metadata as Record<string, unknown> | null;
      if (!metadata) continue;

      const deliveredTo = (metadata['deliveredTo'] as string[]) || [];
      const deliveredAt = metadata['deliveredAt'] as number | undefined;

      if (deliveredTo.includes(deviceId) && deliveredAt && deliveredAt < cutoff) {
        // Reset: remove this deviceId from deliveredTo
        const newDeliveredTo = deliveredTo.filter(id => id !== deviceId);
        await prisma.message.update({
          where: { id: msg.id },
          data: {
            metadata: asJson({
              ...metadata,
              deliveredTo: newDeliveredTo,
              deliveredAt: null,
            }),
          },
        });
        console.info(`[resetStaleDelivering] Reset stale delivery for message ${msg.id} (device ${deviceId})`);
      }
    }
  } catch (error) {
    console.error('[resetStaleDelivering] Error:', error);
  }
}
