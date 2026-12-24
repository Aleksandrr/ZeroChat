/**
 * message.* command implementations.
 *
 * Extracted from command-handlers.ts (RULES.md §1.11): all commands
 * that operate on a single message (delete/edit/pin/react).
 * Most are client-authoritative — the server only validates pending
 * (offline-queue) rows and participation.
 * (setReply/message.reply удалён — директива «вычищаем лишнее api», #63:
 *  реплаи ездят в payload сообщений, команда не отправлялась никем.)
 */
import type {
  MessageDeletePayload,
  MessageEditPayload,
  MessagePinPayload,
  MessageUnpinPayload,
  MessageReactPayload,
  MessageUnreactPayload,
} from '../../types.js';
import { prisma } from '../../../prisma/client.js';
import { verifyChatParticipant } from './command-helpers.js';

export async function deleteMessage(
  payload: MessageDeletePayload,
  issuerId: string,
): Promise<{ deletedCount: number; affectedUserIds?: string[] }> {
  const { messageId, deleteForEveryone } = payload;

  if (deleteForEveryone) {
    // Only allow deleting pending messages (offline delivery queue)
    // Delivered messages are not stored on server - clients manage their own IndexedDB
    // We delete messages that have pendingDeviceId in metadata (offline queue)
    // chatId-фильтр (IDOR-защита, итерация #56): правам уже проверили в
    // canDeleteMessage, что строка принадлежит этому чату; здесь фильтр
    // дублируется на случай прямых вызовов обработчика.
    const deleted = await prisma.$queryRaw<{ id: string }[]>`
      DELETE FROM messages
      WHERE id = ${messageId}
        AND "chatId" = ${payload.chatId}
        AND metadata ? 'pendingDeviceId'
      RETURNING id
    `;

    // Also delete any pending commands for this message (if any)
    await prisma.pendingCommand.deleteMany({
      where: {
        commandType: 'message.delete',
        payload: {
          path: ['messageId'],
          equals: messageId,
        },
      },
    });

    // Broadcast goes to all chat participants — getAffectedUsers will
    // resolve them via chatId. We don't pre-compute here because the
    // chat may already be empty, but chatUsers still has rows.
    return { deletedCount: deleted.length };
  }

  // deleteForMe: only the issuer's OTHER devices need to sync —
  // we must NOT broadcast to other chat participants. We override
  // affectedUserIds so broadcastCommandEvent skips everyone except
  // the issuer.
  return { deletedCount: 0, affectedUserIds: [issuerId] };
}

export async function editMessage(payload: MessageEditPayload, issuerId: string): Promise<{ edited: boolean }> {
  // C2 (ownership validation): Delivered messages are NOT stored on
  // the server (clients manage their own IndexedDB). However, the
  // server DOES store PENDING messages (offline delivery queue) —
  // those we can authoritatively check.
  //
  // For pending messages: the issuer MUST be the message's author.
  // For delivered messages: ownership is verified client-side when
  // the edit event arrives (issuer.userId in metadata must equal
  // the message's senderId). We additionally support an opt-in
  // `expectedAuthorId` field in the payload: if present and the
  // pending message exists, we verify it matches the stored author
  // AND the issuer.
  const pendingMsg = await prisma.message.findUnique({
    where: { id: payload.messageId },
    select: { authorId: true },
  });
  if (pendingMsg) {
    if (pendingMsg.authorId !== issuerId) {
      throw new Error('Можно редактировать только свои сообщения');
    }
    if (payload.expectedAuthorId && payload.expectedAuthorId !== pendingMsg.authorId) {
      throw new Error('Можно редактировать только свои сообщения');
    }
  } else if (payload.expectedAuthorId && payload.expectedAuthorId !== issuerId) {
    // Delivered message (not on server) — if the client declared an
    // expected author that does not match the issuer, reject. The
    // receiving client will additionally verify against its local
    // copy of the message.
    throw new Error('Можно редактировать только свои сообщения');
  }
  return { edited: true };
}

export async function pinMessage(payload: MessagePinPayload, issuerId: string): Promise<{ pinned: boolean }> {
  // Verify user is chat participant (permission check)
  await verifyChatParticipant(payload.chatId, issuerId);
  // No DB operation - clients handle pin state locally via command broadcast
  return { pinned: true };
}

export async function unpinMessage(payload: MessageUnpinPayload, issuerId: string): Promise<{ unpinned: boolean }> {
  // Verify user is chat participant (permission check)
  await verifyChatParticipant(payload.chatId, issuerId);
  // No DB operation - clients handle pin state locally via command broadcast
  return { unpinned: true };
}

export async function reactToMessage(payload: MessageReactPayload, issuerId: string): Promise<{ reacted: boolean }> {
  await verifyChatParticipant(payload.chatId, issuerId);
  return { reacted: true };
}

export async function unreactFromMessage(payload: MessageUnreactPayload, issuerId: string): Promise<{ unreacted: boolean }> {
  await verifyChatParticipant(payload.chatId, issuerId);
  return { unreacted: true };
}
