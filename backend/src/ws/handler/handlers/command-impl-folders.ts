/**
 * folder.* command implementations.
 *
 * Extracted from command-handlers.ts (RULES.md §1.11): per-user chat
 * folders (create/update/delete/move chats/reorder). Folders are
 * strictly per-user — every handler re-verifies folder ownership.
 */
import type {
  FolderCreatePayload,
  FolderUpdatePayload,
  FolderDeletePayload,
  FolderAddChatPayload,
  FolderRemoveChatPayload,
  FolderReorderPayload,
} from '../../types.js';
import { prisma } from '../../../prisma/client.js';

export async function createFolder(payload: FolderCreatePayload, issuerId: string): Promise<{ folderId: string }> {
  const folder = await prisma.userFolder.create({
    data: {
      id: crypto.randomUUID(),
      userId: issuerId,
      name: payload.name,
      color: payload.color ?? null,
      order: payload.order,
    },
  });
  return { folderId: folder.id };
}

export async function updateFolder(payload: FolderUpdatePayload, issuerId: string): Promise<{ updated: boolean }> {
  const folder = await prisma.userFolder.findUnique({ where: { id: payload.folderId } });
  if (!folder || folder.userId !== issuerId) throw new Error('Папка не найдена или доступ запрещен');

  await prisma.userFolder.update({
    where: { id: payload.folderId },
    data: payload.updates,
  });

  return { updated: true };
}

export async function deleteFolder(payload: FolderDeletePayload, issuerId: string): Promise<{ deleted: boolean }> {
  const folder = await prisma.userFolder.findUnique({ where: { id: payload.folderId } });
  if (!folder || folder.userId !== issuerId) throw new Error('Папка не найдена или доступ запрещен');

  if (payload.moveChatsTo) {
    await prisma.chatFolderItem.updateMany({
      where: { folderId: payload.folderId },
      data: { folderId: payload.moveChatsTo },
    });
  }

  await prisma.userFolder.delete({ where: { id: payload.folderId } });
  return { deleted: true };
}

export async function addChatToFolder(payload: FolderAddChatPayload, issuerId: string): Promise<{ added: boolean }> {
  const folder = await prisma.userFolder.findUnique({ where: { id: payload.folderId } });
  if (!folder || folder.userId !== issuerId) throw new Error('Папка не найдена или доступ запрещен');

  const chatUser = await prisma.chatUser.findUnique({
    where: { chatId_userId: { chatId: payload.chatId, userId: issuerId } },
  });
  if (!chatUser) throw new Error('Чат не найден или вы не участник');

  await prisma.chatFolderItem.upsert({
    where: { folderId_chatId: { folderId: payload.folderId, chatId: payload.chatId } },
    update: {},
    create: { id: crypto.randomUUID(), folderId: payload.folderId, chatId: payload.chatId },
  });

  return { added: true };
}

export async function removeChatFromFolder(payload: FolderRemoveChatPayload, issuerId: string): Promise<{ removed: boolean }> {
  const folder = await prisma.userFolder.findUnique({ where: { id: payload.folderId } });
  if (!folder || folder.userId !== issuerId) throw new Error('Папка не найдена или доступ запрещен');

  await prisma.chatFolderItem.delete({
    where: { folderId_chatId: { folderId: payload.folderId, chatId: payload.chatId } },
  });

  return { removed: true };
}

export async function reorderFolder(payload: FolderReorderPayload, issuerId: string): Promise<{ reordered: boolean }> {
  const folder = await prisma.userFolder.findUnique({ where: { id: payload.folderId } });
  if (!folder || folder.userId !== issuerId) throw new Error('Папка не найдена или доступ запрещен');

  await prisma.userFolder.update({
    where: { id: payload.folderId },
    data: { order: payload.newOrder },
  });

  return { reordered: true };
}
