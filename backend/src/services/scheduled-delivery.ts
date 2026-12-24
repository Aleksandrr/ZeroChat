/**
 * Scheduled-message delivery core (feature: delayed messages).
 *
 * Extracted from services/scheduled-messages.ts (RULES.md §1.11): the
 * due-row delivery pipeline — the private (multi-device) and group
 * (sender-key) branches that mirror the LIVE handlers
 * (multi-device-handlers.ts / group-handlers.ts) minus the live sender
 * socket. Deliberately NOT shared with the live path: §1.4 surgical
 * changes — zero regression risk for the hot E2EE pipeline.
 */

import type { Prisma } from '@prisma/client';
import type { ScheduledMessage } from '@prisma/client';

import { prisma } from '../prisma/client.js';
import { logger } from '../utils/logger.js';
import type { WebSocketManager } from '../ws/manager.js';
import type { MessageSchedulePayload } from '../ws/types/commands.js';

/** Narrow the raw JSON column into the typed schedule envelope. */
export function toSchedulePayload(payload: Prisma.JsonValue): MessageSchedulePayload {
  return payload as unknown as MessageSchedulePayload;
}

/** Deliver one due scheduled message; the caller removes the row after. */
export async function deliverScheduledMessage(
  row: ScheduledMessage,
  manager: WebSocketManager,
): Promise<void> {
  const payload = toSchedulePayload(row.payload);

  try {
    // The author may have left the chat since scheduling — drop the row.
    const membership = await prisma.chatUser.findUnique({
      where: { chatId_userId: { chatId: row.chatId, userId: row.senderId } },
      select: { userId: true },
    });
    if (!membership) {
      logger.info({ messageId: row.messageId }, '[scheduled] author left the chat — dropped');
      return;
    }

    const senderUser = await prisma.user.findUnique({
      where: { id: row.senderId },
      select: { username: true },
    });

    if (row.kind === 'private') {
      await deliverPrivate(row, payload, senderUser?.username ?? row.senderId, manager);
    } else {
      await deliverGroup(row, payload, senderUser?.username ?? row.senderId, manager);
    }

    await prisma.chat.update({
      where: { id: row.chatId },
      data: { updatedAt: new Date() },
    });
  } catch (error) {
    logger.error(
      { err: error instanceof Error ? error.message : String(error), messageId: row.messageId },
      '[scheduled] delivery failed — row dropped',
    );
  }
}

/** PRIVATE delivery: mirrors handleMultiDeviceMessage minus the live socket. */
async function deliverPrivate(
  row: ScheduledMessage,
  payload: MessageSchedulePayload,
  senderUsername: string,
  manager: WebSocketManager,
): Promise<void> {
  const recipientId = payload.recipientId!;
  const recipientMessages = payload.recipientMessages ?? [];
  const senderMessages = payload.senderMessages ?? [];
  const messageId = row.messageId;
  const timestamp = Date.now();

  const [recipientDevices, senderDevices] = await Promise.all([
    prisma.device.findMany({
      where: { userId: recipientId, isActive: true },
      select: { deviceId: true, signalDeviceId: true },
    }),
    prisma.device.findMany({
      where: { userId: row.senderId, isActive: true },
      select: { deviceId: true, signalDeviceId: true },
    }),
  ]);

  // Unread bump for the recipient (same live semantics).
  await prisma.chatUser.updateMany({
    where: { chatId: row.chatId, userId: recipientId },
    data: { unreadCount: { increment: 1 } },
  });
  const updated = await prisma.chatUser.findUnique({
    where: { chatId_userId: { chatId: row.chatId, userId: recipientId } },
    select: { unreadCount: true },
  });
  const unreadCount = updated?.unreadCount ?? 1;

  const deliveredToDeviceIds: string[] = [];

  // Online delivery to the recipient's devices.
  for (const client of manager.getClientsByUserId(recipientId)) {
    const encryptedMsg = recipientMessages.find((m) => m.deviceId === client.getSignalDeviceId());
    if (!encryptedMsg) continue;
    const sent = client.send({
      type: 'message',
      payload: {
        chatId: row.chatId,
        senderId: row.senderId,
        senderUsername,
        senderDeviceId: row.senderSignalDeviceId,
        content: encryptedMsg.content,
        messageId,
        timestamp,
        messageType: encryptedMsg.messageType,
        replyTo: payload.replyTo,
        attachments: undefined,
        unreadCount,
        metadata: payload.metadata,
        wasScheduled: true,
      },
      timestamp,
      id: crypto.randomUUID(),
    });
    if (sent) deliveredToDeviceIds.push(client.getDeviceId());
  }

  // Self-delivery to the author's OTHER devices (not the scheduler).
  for (const client of manager.getClientsByUserId(row.senderId)) {
    if (client.getDeviceId() === row.senderDeviceId) continue;
    const encryptedMsg = senderMessages.find((m) => m.deviceId === client.getSignalDeviceId());
    if (!encryptedMsg) continue;
    const sent = client.send({
      type: 'message',
      payload: {
        chatId: row.chatId,
        senderId: row.senderId,
        senderUsername,
        senderDeviceId: row.senderSignalDeviceId,
        content: encryptedMsg.content,
        messageId,
        timestamp,
        messageType: encryptedMsg.messageType,
        replyTo: payload.replyTo,
        attachments: undefined,
        unreadCount: 0,
        isSelfDelivery: true,
        metadata: payload.metadata,
        wasScheduled: true,
      },
      timestamp,
      id: crypto.randomUUID(),
    });
    if (sent) deliveredToDeviceIds.push(client.getDeviceId());
  }

  // Pending storage for offline devices (recipient + author's others).
  const storeRow = async (
    encrypted: { deviceId: number; content: string; messageType: number },
    targetUserId: string,
    device: { deviceId: string; signalDeviceId: number | null },
    isSelfDelivery: boolean,
  ) => {
    await prisma.message.create({
      data: {
        id: `${messageId}-${isSelfDelivery ? 'sender-' : ''}${encrypted.deviceId}`,
        chatId: row.chatId,
        authorId: row.senderId,
        content: encrypted.content,
        type: 'TEXT',
        encrypted: true,
        metadata: {
          recipientId: targetUserId,
          recipientDeviceId: encrypted.deviceId,
          senderDeviceId: row.senderSignalDeviceId,
          messageType: encrypted.messageType,
          deliveredTo: deliveredToDeviceIds,
          pendingDeviceId: device.deviceId,
          originalMessageId: messageId,
          ...(isSelfDelivery ? { isSelfDelivery: true } : {}),
          ...(payload.metadata?.['replyTo'] !== undefined
            ? { replyTo: payload.metadata['replyTo'] }
            : {}),
          ...(payload.replyTo ? { replyTo: payload.replyTo } : {}),
        },
      },
    });
  };

  for (const encrypted of recipientMessages) {
    const device = recipientDevices.find((d) => d.signalDeviceId === encrypted.deviceId);
    if (device && !deliveredToDeviceIds.includes(device.deviceId)) {
      await storeRow(encrypted, recipientId, device, false);
    }
  }
  for (const encrypted of senderMessages) {
    const device = senderDevices.find((d) => d.signalDeviceId === encrypted.deviceId);
    if (device && !deliveredToDeviceIds.includes(device.deviceId) && device.deviceId !== row.senderDeviceId) {
      await storeRow(encrypted, row.senderId, device, true);
    }
  }
}

/** GROUP delivery: mirrors handleGroupMessage minus the live socket. */
async function deliverGroup(
  row: ScheduledMessage,
  payload: MessageSchedulePayload,
  senderUsername: string,
  manager: WebSocketManager,
): Promise<void> {
  const content = payload.content!;
  const messageId = row.messageId;
  const timestamp = Date.now();

  // GV2: PENDING members don't receive scheduled messages.
  const chatMembers = await prisma.chatUser.findMany({
    where: { chatId: row.chatId, status: 'ACTIVE' },
    select: { userId: true },
  });

  const memberUserIds = chatMembers.map((m) => m.userId);
  const allMemberDevices = await prisma.device.findMany({
    where: { userId: { in: memberUserIds }, isActive: true },
    select: { deviceId: true, userId: true, signalDeviceId: true },
  });

  // Unread bumps for everyone except the author (live semantics).
  const memberUnreadCounts = new Map<string, number>();
  for (const member of chatMembers) {
    if (member.userId === row.senderId) continue;
    await prisma.chatUser.updateMany({
      where: { chatId: row.chatId, userId: member.userId },
      data: { unreadCount: { increment: 1 } },
    });
    const updated = await prisma.chatUser.findUnique({
      where: { chatId_userId: { chatId: row.chatId, userId: member.userId } },
      select: { unreadCount: true },
    });
    memberUnreadCounts.set(member.userId, updated?.unreadCount ?? 1);
  }

  const onlineDeviceIds = new Set<string>();

  for (const member of chatMembers) {
    for (const client of manager.getClientsByUserId(member.userId)) {
      // Skip the scheduling device — it already has the local echo.
      if (member.userId === row.senderId && client.getDeviceId() === row.senderDeviceId) {
        continue;
      }
      const unreadCount =
        member.userId === row.senderId ? 0 : (memberUnreadCounts.get(member.userId) ?? 1);
      const sent = client.send({
        type: 'group_message',
        payload: {
          chatId: row.chatId,
          content,
          senderUserId: row.senderId,
          senderUsername,
          senderDeviceId: row.senderSignalDeviceId,
          messageId,
          timestamp,
          senderKeyId: payload.senderKeyId,
          replyTo: payload.replyTo,
          attachments: undefined,
          senderKeyDistribution: payload.senderKeyDistribution,
          unreadCount,
          metadata: payload.metadata,
          wasScheduled: true,
        },
        timestamp,
        id: messageId,
      });
      if (sent) onlineDeviceIds.add(client.getDeviceId());
    }
  }

  // Pending storage for offline devices (all members except scheduler).
  const offlineDevices = allMemberDevices.filter(
    (d) => !onlineDeviceIds.has(d.deviceId) && !(d.userId === row.senderId && d.deviceId === row.senderDeviceId),
  );

  for (const device of offlineDevices) {
    await prisma.message.create({
      data: {
        id: `${messageId}-pending-${device.deviceId}`,
        chatId: row.chatId,
        authorId: row.senderId,
        content,
        type: 'TEXT',
        encrypted: true,
        metadata: {
          senderKeyId: payload.senderKeyId,
          senderDeviceId: row.senderSignalDeviceId,
          messageType: 'sender_key',
          pendingDeviceId: device.deviceId,
          isGroupPending: true,
          ...(device.userId === row.senderId ? { isSelfDelivery: true } : {}),
          senderKeyDistribution: payload.senderKeyDistribution,
          ...(payload.metadata ?? {}),
          ...(payload.replyTo ? { replyTo: payload.replyTo } : {}),
        },
      },
    });
  }
}
