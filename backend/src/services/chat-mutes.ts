/**
 * Per-user chat mutes (notifications/mutes feature): one row per
 * (user, chat) in chat_user_mutes.
 * Extracted from services/chats.ts (RULES.md §1.11).
 */
import { prisma } from '../prisma/client.js';
import { ChatError } from './chats.js';

// ==================== Per-user Chat Mutes (notifications/mutes feature) ====================

/**
 * Замьютить чат для КОНКРЕТНОГО пользователя.
 *
 * Семантика per-user (не chat-global): мьют — приватное состояние мьютившего,
 * другие участники чата не должны иметь возможности его вычислить (поэтому
 * легаси-колонки chats.isMuted/mutedUntil не трогаем).
 *
 * @param mutedUntil null = «навсегда»; иначе момент окончания (UTC)
 * @returns актуальное состояние мьюта для ответа команды
 */
export async function setUserChatMute(
  userId: string,
  chatId: string,
  mutedUntil: Date | null
): Promise<{ muted: boolean; mutedUntil: string | null }> {
  const chatUser = await prisma.chatUser.findUnique({
    where: { chatId_userId: { chatId, userId } },
    select: { id: true },
  });
  if (!chatUser) {
    throw new ChatError('Not a participant of this chat', 'NOT_PARTICIPANT', 403);
  }

  await prisma.chatUserMute.upsert({
    where: { userId_chatId: { userId, chatId } },
    create: { userId, chatId, mutedUntil },
    update: { mutedUntil },
  });

  return { muted: true, mutedUntil: mutedUntil?.toISOString() ?? null };
}

/**
 * Снять мьют с чата для конкретного пользователя (no-op, если мьюта нет).
 */
export async function clearUserChatMute(
  userId: string,
  chatId: string
): Promise<{ unmuted: boolean }> {
  const chatUser = await prisma.chatUser.findUnique({
    where: { chatId_userId: { chatId, userId } },
    select: { id: true },
  });
  if (!chatUser) {
    throw new ChatError('Not a participant of this chat', 'NOT_PARTICIPANT', 403);
  }

  await prisma.chatUserMute.deleteMany({ where: { userId, chatId } });
  return { unmuted: true };
}

/**
 * Отметить сообщения как прочитанные
 */
