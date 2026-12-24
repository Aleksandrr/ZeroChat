/**
 * Profile update broadcast (feature: avatar system).
 *
 * When a user changes their profile (avatar / displayName / username),
 * online chat partners receive a 'profile_update' WS event so lists and
 * caches update live. Mirrors the fan-out shape of broadcastPresence
 * (ws/handler/handlers/presence-handlers.ts) but is NOT gated by
 * showOnlineStatus — it carries no presence information.
 */

import { prisma } from '../prisma/client.js';
import type { WebSocketManager } from './manager.js';

export interface ProfileUpdatePayload {
  userId: string;
  username?: string;
  displayName?: string | null;
  avatar?: string | null;
}

/**
 * Collect the distinct user IDs who share at least one chat with userId.
 */
async function collectChatPartnerIds(userId: string): Promise<Set<string>> {
  const chats = await prisma.chatUser.findMany({
    where: { userId },
    select: {
      chat: {
        select: {
          chatUsers: {
            select: { userId: true },
          },
        },
      },
    },
  });

  const partnerIds = new Set<string>();
  for (const chatUser of chats) {
    for (const cu of chatUser.chat.chatUsers) {
      if (cu.userId !== userId) {
        partnerIds.add(cu.userId);
      }
    }
  }
  return partnerIds;
}

/**
 * Push a profile change to every online chat partner (all their devices)
 * and to the author's own other devices.
 */
export async function broadcastProfileUpdate(
  manager: WebSocketManager,
  payload: ProfileUpdatePayload,
): Promise<void> {
  try {
    const recipients = await collectChatPartnerIds(payload.userId);
    // Own devices too — multi-device profile consistency without refetch.
    recipients.add(payload.userId);

    const envelope = {
      type: 'profile_update',
      payload,
      timestamp: Date.now(),
      id: crypto.randomUUID(),
    };

    for (const recipientId of recipients) {
      for (const client of manager.getClientsByUserId(recipientId)) {
        client.send(envelope);
      }
    }
  } catch (error) {
    console.error('[ProfileUpdate] Error broadcasting profile update:', error);
  }
}
