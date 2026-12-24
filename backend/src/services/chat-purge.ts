/**
 * Chat purge — the single thorough "delete a chat for everyone" routine.
 *
 * Shared by the `chat.delete` WS command (command-impl-chats.ts) and the
 * REST `DELETE /chats/:chatId` route (services/chat-groups.ts). Before this
 * module existed the two paths diverged: the WS command deleted legacy
 * File rows + messages, while the REST route relied on FK cascades only —
 * and BOTH leaked E2EE media blobs (MediaObject.chat is SetNull by design,
 * so chat deletion orphaned the rows and their on-disk .blob files) and
 * group sender-key rows (SenderKeyDistribution* have no FK to Chat).
 *
 * Owner directive 2026-09-23: a deleted chat must be gone for BOTH (all)
 * participants, permanently, including attachments and messages.
 *
 * Ordering (mirrors services/account-deletion.ts, the reviewed gold
 * standard): collect rows first, delete rows in ONE transaction, then
 * unlink files from disk best-effort — a missing file degrades to a log
 * line, never a failed chat deletion.
 */
import { rm } from 'node:fs/promises';

import pino from 'pino';

import { prisma } from '../prisma/client.js';
import { mediaFilePath } from './media.js';

// Structured logging (same options as ws command-security.ts — kept local so
// the services layer never imports from the ws layer).
const loggerOptions: pino.LoggerOptions = {
  level: process.env['LOG_LEVEL'] || 'info',
  timestamp: pino.stdTimeFunctions.isoTime,
};
if (process.env['NODE_ENV'] !== 'production') {
  loggerOptions.transport = {
    target: 'pino-pretty',
    options: { colorize: true, translateTime: 'HH:MM:ss Z', ignore: 'pid,hostname' },
  };
}
const purgeLogger = pino(loggerOptions);

export interface PurgeChatResult {
  /** Participants captured BEFORE the membership rows were deleted. */
  affectedUserIds: string[];
  messageCount: number;
  mediaCount: number;
  fileCount: number;
}

export async function purgeChatCompletely(chatId: string): Promise<PurgeChatResult> {
  // --- 1. Collect (before any deletion)
  const chatUsers = await prisma.chatUser.findMany({
    where: { chatId },
    select: { userId: true },
  });
  const affectedUserIds = chatUsers.map((cu) => cu.userId);

  // Legacy attachment system: Message.file → File (path on disk).
  const messages = await prisma.message.findMany({
    where: { chatId },
    select: { id: true, file: { select: { id: true, path: true } } },
  });
  const fileRows = messages
    .map((m) => m.file)
    .filter((f): f is { id: string; path: string } => f !== null);

  // E2EE media relay blobs linked to this chat (MediaObject.chatId).
  const mediaRows = await prisma.mediaObject.findMany({
    where: { chatId },
    select: { id: true, storageKey: true },
  });

  // --- 2. Rows (single transaction)
  await prisma.$transaction([
    // Legacy files (optional relation — no FK cascade from Message).
    ...(fileRows.length > 0
      ? [prisma.file.deleteMany({ where: { id: { in: fileRows.map((f) => f.id) } } })]
      : []),
    // Messages (cascade would also take readStatuses).
    prisma.message.deleteMany({ where: { chatId } }),
    // Group E2EE key material — plain chatId columns, no FK to Chat.
    prisma.senderKeyDistributionMessage.deleteMany({ where: { chatId } }),
    prisma.senderKeyDistribution.deleteMany({ where: { chatId } }),
    // E2EE media rows (MediaDelivery cascades per-row).
    ...(mediaRows.length > 0
      ? [prisma.mediaObject.deleteMany({ where: { id: { in: mediaRows.map((m) => m.id) } } })]
      : []),
    // Membership rows (chatUserMutes cascade per-row).
    prisma.chatUser.deleteMany({ where: { chatId } }),
    // The chat itself (ScheduledMessage / ChatJoinRequest / ChatFolderItem
    // cascade via FK).
    prisma.chat.delete({ where: { id: chatId } }),
  ]);

  // --- 3. Disk (best-effort — rows are already gone)
  const diskCleanups: Promise<void>[] = [];
  for (const file of fileRows) {
    diskCleanups.push(
      rm(file.path, { force: true }).catch((error) => {
        purgeLogger.error(
          { chatId, filePath: file.path, error: error instanceof Error ? error.message : String(error) },
          'Failed to delete legacy file from disk during chat purge',
        );
      }),
    );
  }
  for (const media of mediaRows) {
    diskCleanups.push(
      rm(mediaFilePath(media.storageKey), { force: true }).catch((error) => {
        purgeLogger.error(
          { chatId, storageKey: media.storageKey, error: error instanceof Error ? error.message : String(error) },
          'Failed to delete E2EE media blob from disk during chat purge',
        );
      }),
    );
  }
  await Promise.all(diskCleanups);

  purgeLogger.info(
    {
      chatId,
      deletedFor: affectedUserIds.length,
      messageCount: messages.length,
      fileCount: fileRows.length,
      mediaCount: mediaRows.length,
    },
    'Chat purged completely (messages, legacy files, E2EE media blobs, sender keys)',
  );

  return {
    affectedUserIds,
    messageCount: messages.length,
    mediaCount: mediaRows.length,
    fileCount: fileRows.length,
  };
}
