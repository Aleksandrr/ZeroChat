/**
 * Scheduled (delayed) messages — schedule/cancel/list + delivery sweep.
 *
 * Owner directive 2026-09-21: "отложенные сообщения по ПКМ или долгому
 * тапу кнопки отправить" with an explicit E2EE constraint to think
 * through. The answer (fixed in this design):
 *
 *   The client encrypts the message ONCE, exactly as a normal send —
 *   double-ratchet copies per device for private chats, a sender-key
 *   ciphertext + SKDM for groups. The server receives ONLY ciphertext
 *   (same trust model as pending offline messages) plus sendAt, stores
 *   it in a transit queue and runs the standard delivery pipeline when
 *   the time arrives. No re-encryption, no plaintext on the server, no
 *   key exposure. Recipients' ratchets handle the delayed arrival via
 *   the standard skipped-message-keys mechanism (out-of-order delivery
 *   tolerance built into Signal's double ratchet and sender keys).
 *
 * The delivery core lives in scheduled-delivery.ts (RULES.md §1.11).
 * Devices registered AFTER scheduling have no encrypted copy — the
 * copies were bound to the devices known at schedule time (same
 * semantics as pending messages for offline devices).
 */

import type { Prisma } from '@prisma/client';

import { prisma } from '../prisma/client.js';
import { logger } from '../utils/logger.js';
import type { WebSocketManager } from '../ws/manager.js';
import type { MessageSchedulePayload } from '../ws/types/commands.js';
import { deliverScheduledMessage } from './scheduled-delivery.js';

/** Lower/upper bounds for sendAt (epoch ms). */
export const SCHEDULE_MIN_DELAY_MS = 10_000; // 10 s — allows tests & "send in a minute"
export const SCHEDULE_MAX_DELAY_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
/** Cap per ciphertext field (base64 chars) — text envelopes are ~KBs. */
const MAX_CIPHERTEXT_LENGTH = 70_000;
/** Max devices per copies array (per-user device limit headroom). */
const MAX_DEVICES = 100;

export class ScheduleError extends Error {
  code: string;
  status: number;
  constructor(message: string, code: string, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

// ==================== Schedule / cancel / list ====================

export async function scheduleMessage(
  input: MessageSchedulePayload,
  issuerId: string,
  issuerDeviceId: string,
  issuerSignalDeviceId: number,
): Promise<{ scheduleId: string; messageId: string; sendAt: string }> {
  const { chatId, messageId, kind, sendAt } = input;
  const now = Date.now();

  if (sendAt < now + SCHEDULE_MIN_DELAY_MS) {
    throw new ScheduleError('Время отправки слишком близкое', 'SCHEDULE_TOO_SOON');
  }
  if (sendAt > now + SCHEDULE_MAX_DELAY_MS) {
    throw new ScheduleError('Отложенную отправку нельзя ставить дальше чем на 30 дней', 'SCHEDULE_TOO_FAR');
  }

  // Membership: the sender must participate in the chat. For private
  // chats the recipient must be a participant too (mirrors the live
  // multi-device handler's sender+recipient membership check).
  const senderMembership = await prisma.chatUser.findUnique({
    where: { chatId_userId: { chatId, userId: issuerId } },
    select: { userId: true },
  });
  if (!senderMembership) {
    throw new ScheduleError('Вы не участник этого чата', 'NOT_PARTICIPANT', 403);
  }

  if (kind === 'private') {
    if (!input.recipientId || !input.recipientMessages?.length) {
      throw new ScheduleError('Некорректный конверт отложенного сообщения', 'BAD_ENVELOPE');
    }
    if (input.recipientMessages.length > MAX_DEVICES || (input.senderMessages?.length ?? 0) > MAX_DEVICES) {
      throw new ScheduleError('Слишком много устройств в конверте', 'BAD_ENVELOPE');
    }
    const recipientMembership = await prisma.chatUser.findUnique({
      where: { chatId_userId: { chatId, userId: input.recipientId } },
      select: { userId: true },
    });
    if (!recipientMembership) {
      throw new ScheduleError('Получатель не участвует в этом чате', 'RECIPIENT_NOT_PARTICIPANT', 403);
    }
    for (const msg of input.recipientMessages) {
      if (msg.content.length > MAX_CIPHERTEXT_LENGTH) {
        throw new ScheduleError('Зашифрованное сообщение слишком большое', 'PAYLOAD_TOO_LARGE', 413);
      }
    }
  } else if (kind === 'group') {
    if (!input.content) {
      throw new ScheduleError('Некорректный конверт отложенного сообщения', 'BAD_ENVELOPE');
    }
    if (input.content.length > MAX_CIPHERTEXT_LENGTH) {
      throw new ScheduleError('Зашифрованное сообщение слишком большое', 'PAYLOAD_TOO_LARGE', 413);
    }
  } else {
    throw new ScheduleError('Неизвестный тип отложенного сообщения', 'BAD_ENVELOPE');
  }

  // Upsert semantics: re-scheduling the same logical messageId replaces
  // the pending row (idempotent client retries don't create duplicates).
  const row = await prisma.scheduledMessage.upsert({
    where: { messageId },
    update: { sendAt: new Date(sendAt), payload: input as unknown as Prisma.InputJsonValue },
    create: {
      chatId,
      senderId: issuerId,
      senderDeviceId: issuerDeviceId,
      senderSignalDeviceId: issuerSignalDeviceId,
      messageId,
      kind,
      sendAt: new Date(sendAt),
      payload: input as unknown as Prisma.InputJsonValue,
    },
  });

  return { scheduleId: row.id, messageId: row.messageId, sendAt: row.sendAt.toISOString() };
}

export async function cancelScheduledMessage(
  chatId: string,
  messageId: string,
  issuerId: string,
): Promise<{ cancelled: boolean }> {
  // Only the author may cancel, and only while the row still exists
  // (delivered rows are deleted — a second cancel is a no-op).
  const row = await prisma.scheduledMessage.findUnique({ where: { messageId } });
  if (!row || row.chatId !== chatId) return { cancelled: false };
  if (row.senderId !== issuerId) {
    throw new ScheduleError('Отменить отложенное сообщение может только автор', 'NOT_AUTHOR', 403);
  }
  await prisma.scheduledMessage.delete({ where: { id: row.id } });
  return { cancelled: true };
}

export async function listScheduledMessages(chatId: string, userId: string) {
  // Membership gate — a foreign user must not learn that a chat has
  // pending scheduled traffic.
  const membership = await prisma.chatUser.findUnique({
    where: { chatId_userId: { chatId, userId } },
    select: { userId: true },
  });
  if (!membership) {
    throw new ScheduleError('Вы не участник этого чата', 'NOT_PARTICIPANT', 403);
  }

  // Scheduled messages are the AUTHOR's private drafts: the list only
  // surfaces the requesting user's own pending rows.
  const rows = await prisma.scheduledMessage.findMany({
    where: { chatId, senderId: userId },
    orderBy: { sendAt: 'asc' },
  });

  return rows.map((row) => ({
    messageId: row.messageId,
    kind: row.kind,
    sendAt: row.sendAt.toISOString(),
  }));
}

// ==================== Delivery sweep ====================

/** Sweep all due rows. Exported for tests and the interval sweeper. */
export async function deliverDueScheduledMessages(manager: WebSocketManager): Promise<number> {
  const due = await prisma.scheduledMessage.findMany({
    where: { sendAt: { lte: new Date() } },
    orderBy: { sendAt: 'asc' },
    take: 100,
  });

  for (const row of due) {
    await deliverScheduledMessage(row, manager);
    // Transit queue semantics: the row is removed whether delivery
    // succeeded, was skipped (author left) or failed (logged).
    await prisma.scheduledMessage.delete({ where: { id: row.id } }).catch(() => undefined);
  }

  return due.length;
}

// ==================== Interval sweeper ====================

const SWEEP_INTERVAL_MS = 15_000;
let sweeperTimer: ReturnType<typeof setInterval> | null = null;

export function startScheduledMessageSweeper(manager: WebSocketManager): void {
  if (sweeperTimer) return;
  sweeperTimer = setInterval(() => {
    void deliverDueScheduledMessages(manager).catch((error) => {
      logger.error({ err: error }, '[scheduled] sweep error');
    });
  }, SWEEP_INTERVAL_MS);
  // Don't hold the event loop open on shutdown.
  sweeperTimer.unref?.();
  logger.info('[scheduled] sweeper started (15s interval)');
}

export function stopScheduledMessageSweeper(): void {
  if (sweeperTimer) {
    clearInterval(sweeperTimer);
    sweeperTimer = null;
  }
}
