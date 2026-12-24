/**
 * Shared helpers for command implementations: JSON narrowing, target
 * extraction, affected-user resolution, participation checks and
 * pending-data cleanup.
 *
 * Extracted from command-handlers.ts (RULES.md §1.11).
 */
import { Prisma } from '@prisma/client';
import type { CommandPayload, CommandType } from '../../types.js';
import { prisma } from '../../../prisma/client.js';
import { commandLogger } from './command-security.js';

/**
 * Prisma JSON columns require InputJsonValue; our payload interfaces carry
 * no index signatures, so narrow through unknown (values are plain
 * JSON-serializable objects at runtime).
 */
export function asJson(value: unknown): Prisma.InputJsonValue {
  return value as unknown as Prisma.InputJsonValue;
}

function extractTargets(command: CommandType, payload: CommandPayload): { chatId?: string; userId?: string; folderId?: string } {
  // DIRECT USER COMMANDS: событие адресовано ОДНОМУ конкретному
  // пользователю (payload.userId), а не всему чату — chatId в payload
  // нужен только для проверки участия и НЕ должен расширять рассылку
  // (иначе все участники узнавали бы о состоянии хранилища получателя).
  if (DIRECT_USER_COMMANDS.has(command) && 'userId' in payload) {
    return { userId: payload.userId as string };
  }
  // Folder commands: resolve via folderId FIRST (before chatId) so that
  // folder.add_chat / folder.remove_chat don't accidentally broadcast to
  // all chat participants — only the folder owner should receive them.
  if (command.startsWith('folder.') && 'folderId' in payload) {
    return { folderId: payload.folderId as string };
  }
  if ('chatId' in payload) return { chatId: payload.chatId as string };
  if ('userId' in payload) return { userId: payload.userId as string };
  return {};
}

/**
 * Per-user commands: these mutate the issuer's per-chat state
 * (mute/archive/pin folders). They MUST NOT be broadcast to other
 * chat participants — that would leak the issuer's per-user view
 * (e.g. Alice mutes a chat with Bob → Bob would receive a
 * `chat.mute` event and could infer Alice muted him).
 *
 * The broadcast for these commands goes ONLY to the issuer's OTHER
 * devices (for multi-device sync), never to other participants.
 */
export const PER_USER_COMMANDS = new Set<CommandType>([
  'chat.mute',
  'chat.unmute',
  'chat.archive',
  'chat.unarchive',
  'chat.pin',
  'chat.unpin',
]);

/**
 * Команды, событие которых адресовано ОДНОМУ пользователю из payload
 * (payload.userId), а не всем участникам чата. Сейчас это только
 * media.delivery_refused: уведомление «получатель не смог принять
 * вложение» должен видеть лишь автор вложения.
 */
export const DIRECT_USER_COMMANDS = new Set<CommandType>([
  'media.delivery_refused',
]);

export async function getAffectedUsers(
  command: CommandType,
  payload: CommandPayload,
  issuerUserId?: string,
): Promise<string[]> {
  const targets = extractTargets(command, payload);
  const affectedUsers = new Set<string>();

  // PER_USER_COMMANDS short-circuit: only the issuer's other
  // devices need to sync. We deliberately skip the chatId lookup
  // (saving a SQL round-trip) and avoid leaking the issuer's
  // per-user state to other chat participants.
  if (PER_USER_COMMANDS.has(command)) {
    if (issuerUserId) {
      affectedUsers.add(issuerUserId);
    }
    return Array.from(affectedUsers);
  }

  if (targets.folderId) {
    // Folder commands are per-user: resolve folderId → userId and
    // broadcast ONLY to the folder owner's devices.
    const folder = await prisma.userFolder.findUnique({
      where: { id: targets.folderId },
      select: { userId: true },
    });
    if (folder) {
      affectedUsers.add(folder.userId);
    }
  } else if (targets.chatId) {
    // GV2: only ACTIVE members are affected by command fan-out.
    const chatUsers = await prisma.chatUser.findMany({
      where: { chatId: targets.chatId, status: 'ACTIVE' },
      select: { userId: true },
    });
    chatUsers.forEach(cu => affectedUsers.add(cu.userId));
  } else if (targets.userId) {
    affectedUsers.add(targets.userId);
  }

  // Always include the issuer so their OTHER devices get the event.
  // The sender's CURRENT device is excluded in broadcastCommandEvent
  // via the deviceId check. This ensures that any command executed on
  // one device (e.g. folder.create, folder.reorder) is synced to all
  // of the issuer's other devices — even for commands without a chatId
  // or userId in the payload.
  if (issuerUserId) {
    affectedUsers.add(issuerUserId);
  }

  return Array.from(affectedUsers);
}

export async function verifyChatParticipant(chatId: string, userId: string): Promise<void> {
  const chatUser = await prisma.chatUser.findUnique({
    where: { chatId_userId: { chatId, userId } },
  });

  if (!chatUser) throw new Error('Вы не являетесь участником этого чата');
}

/**
 * Cleanup pending data for a user that has been removed from (or has
 * left) a chat. When their other devices come back online, they would
 * otherwise receive stale command events (message.edit, message.pin,
 * chat.update, etc.) for a chat they no longer have access to — which
 * would either error out on the client or, worse, desync their local
 * state.
 *
 * We also delete pending MESSAGES (the encrypted blobs stored for
 * offline devices) so a removed user's devices don't decrypt a
 * message that was sent before they were removed but delivered after.
 *
 * We match on `payload->>'chatId' = $chatId` (the JSONB column is
 * indexed well enough for this volume), and only for commands that
 * target a specific chat. Commands without a chatId (folder.create,
 * etc.) are not affected.
 */
export async function cleanupPendingDataForUserInChat(
  userId: string,
  chatId: string,
): Promise<void> {
  try {
    // The `payload` column is JSONB. We use a JSONB filter via Prisma's
    // `path` + `equals` predicate — this is the same pattern used by
    // deleteMessage's pending-command cleanup.
    await prisma.pendingCommand.deleteMany({
      where: {
        userId,
        OR: [
          { payload: { path: ['chatId'], equals: chatId } },
          // Some commands (e.g. message.* family) store chatId at the
          // top level of payload — handled by the path above.
          // No nested variants exist today, but the OR is here for
          // future-proofing.
        ],
      },
    });

    // Delete pending encrypted message blobs authored for this user's
    // devices in this chat. The `messages.metadata->>'pendingDeviceId'`
    // field is set by multi-device-handlers.ts / group-handlers.ts
    // when a message is queued for an offline device. We resolve the
    // user's devices via a subquery so the cleanup works even if the
    // device rows have changed since the message was queued.
    //
    // We use $executeRawUnsafe with explicit parameters to avoid any
    // issues with Prisma's tagged-template SQL parser and the
    // PostgreSQL JSONB `->>` operator.
    await prisma.$executeRawUnsafe(
      `DELETE FROM messages
       WHERE "chatId" = $1
         AND metadata->>'pendingDeviceId' IN (
           SELECT "deviceId" FROM devices WHERE "userId" = $2
         )`,
      chatId,
      userId,
    );
  } catch (error) {
    // Don't fail the parent operation (leaveChat/removeParticipant)
    // just because cleanup failed — log and move on.
    commandLogger.error(
      {
        userId,
        chatId,
        error: error instanceof Error ? error.message : String(error),
      },
      'Failed to cleanup pending data for removed user',
    );
  }
}
