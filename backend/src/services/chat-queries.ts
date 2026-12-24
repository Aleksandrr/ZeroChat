/**
 * Chat read model: per-user chat list, chat detail and mark-as-read.
 * Extracted from services/chats.ts (RULES.md §1.11).
 */
import { prisma } from '../prisma/client.js';
import { Prisma } from '@prisma/client';
import { decryptAvatarField } from './avatar-at-rest.js';
import { visibleLastSeen, visibleStatus } from '../utils/presence-privacy.js';
import type { MarkAsReadInput, MarkAsReadResult } from './chats.js';
import { ChatError } from './chats.js';

export async function getChatById(chatId: string, userId: string) {
  const chat = await prisma.chat.findUnique({
    where: { id: chatId },
    include: {
      chatUsers: {
        include: {
          user: {
            select: {
              id: true,
              username: true,
              displayName: true,
              avatar: true,
              status: true,
              lastSeen: true,
              showOnlineStatus: true,
            },
          },
        },
      },
      messages: {
        take: 50,
        orderBy: { createdAt: 'desc' },
        include: {
          author: {
            select: { id: true, username: true },
          },
        },
      },
    },
  });

  if (!chat) {
    throw new ChatError('Chat not found', 'CHAT_NOT_FOUND', 404);
  }

  const isParticipant = chat.chatUsers.some((cu) => cu.userId === userId);
  if (!isParticipant) {
    throw new ChatError('Access denied', 'ACCESS_DENIED', 403);
  }

  return {
    ...chat,
    // At-rest avatars: decrypt for the authenticated response (avatar-at-rest).
    avatar: decryptAvatarField(chat.avatar),
    chatUsers: chat.chatUsers.map((cu) => ({
      ...cu,
      user: { ...cu.user, avatar: decryptAvatarField(cu.user.avatar) },
    })),
    isSystem: chat.type === 'SYSTEM', // Добавляем флаг системного чата
    messages: chat.messages.reverse(),
  };
}

/**
 * Получить список чатов пользователя
 */
export async function getUserChats(userId: string) {
  const chats = await prisma.chat.findMany({
    where: {
      chatUsers: {
        some: { userId },
      },
      // Exclude SYSTEM chats - they are fetched via /chats/system endpoint
      type: { not: 'SYSTEM' },
    },
    include: {
      chatUsers: {
        include: {
          user: {
            select: {
              id: true,
              username: true,
              displayName: true,
              avatar: true,
              status: true,
              lastSeen: true,
              showOnlineStatus: true,
            },
          },
        },
      },
      messages: {
        take: 1,
        orderBy: { createdAt: 'desc' },
        where: { encrypted: false },
        include: {
          author: {
            select: { id: true, username: true },
          },
        },
      },
    },
    orderBy: [
      { type: 'asc' },  // FAVORITES first (alphabetically before GROUP, PRIVATE, SYSTEM)
      { updatedAt: 'desc' }
    ],
  });


  // Move FAVORITES chat to the top if exists (extra safety)
  const favoritesChat = chats.find(c => c.type === 'FAVORITES');
  const otherChats = chats.filter(c => c.type !== 'FAVORITES');
  const sortedChats = favoritesChat
    ? [favoritesChat, ...otherChats.sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())]
    : chats;

  // Получаем устройства всех участников
  const userIds = sortedChats.flatMap((c) => c.chatUsers.map((cu) => cu.user.id));
  const devices = await prisma.device.findMany({
    where: { userId: { in: userIds }, isActive: true },
    select: { userId: true, deviceId: true, signalDeviceId: true },
  });

  const deviceMap = new Map<string, number | null>();
  devices.forEach((d) => deviceMap.set(d.userId, d.signalDeviceId));

  // Получаем непрочитанные сообщения
  const chatUserData = await prisma.chatUser.findMany({
    where: {
      userId,
      chatId: { in: sortedChats.map((c) => c.id) },
    },
    select: { chatId: true, unreadCount: true, isArchived: true, isPinned: true, status: true },
  });
  const unreadMap = new Map(chatUserData.map((cu) => [cu.chatId, cu.unreadCount]));
  // GV2 (feature 2026-12-23): my own member status per chat, so the client
  // can render the accept/decline banner for PENDING invitees.
  const myStatusMap = new Map(chatUserData.map((cu) => [cu.chatId, cu.status]));
  const archivedSet = new Set(
    chatUserData.filter((cu) => cu.isArchived).map((cu) => cu.chatId),
  );

  // Персональные пины (директива 2026-09-24): тот же per-user паттерн —
  // читаем membership-строку запросившего, чат-глобальная колонка
  // chats."isPinned" намеренно не читается.
  const pinnedSet = new Set(
    chatUserData.filter((cu) => cu.isPinned).map((cu) => cu.chatId),
  );

  // Получаем ПЕРСОНАЛЬНЫЕ мьюты пользователя (notifications/mutes feature).
  // Это per-user состояние: chats.isMuted (chat-global, легаси) намеренно
  // НЕ читается — мьют не должен быть виден другим участникам чата.
  // Просроченные записи вычищаются лениво прямо здесь (mute «до 8 часов»
  // не требует отдельного cron-джоба).
  await prisma.chatUserMute.deleteMany({
    where: { userId, mutedUntil: { lt: new Date() } },
  });
  const muteRows = await prisma.chatUserMute.findMany({
    where: {
      userId,
      chatId: { in: sortedChats.map((c) => c.id) },
    },
    select: { chatId: true, mutedUntil: true },
  });
  const muteMap = new Map(muteRows.map((m) => [m.chatId, m.mutedUntil]));

  return sortedChats.map((chat) => {
    const otherParticipant = !chat.isGroup && chat.chatUsers.length === 2
      ? chat.chatUsers.find((cu) => cu.userId !== userId)
      : null;

    const lastMessage = chat.messages[0];

    // Build participants array - for group chats include all members
    const participants = chat.isGroup
      ? chat.chatUsers
          // GV2: PENDING invitees are not participants yet — they show in
          // the group info dialog, not in the member list.
          .filter((cu) => cu.status === 'ACTIVE')
          .map((cu) => ({
            userId: cu.user.id,
            username: cu.user.username,
            displayName: cu.user.displayName,
            avatar: decryptAvatarField(cu.user.avatar),
            status: visibleStatus(cu.user),
            lastSeen: visibleLastSeen(cu.user),
            deviceId: deviceMap.get(cu.user.id)?.toString() || '',
            needsSession: false,
            role: cu.role,
            joinedAt: cu.joinedAt?.toISOString() || null,
          }))
      : otherParticipant
        ? [{
            userId: otherParticipant.user.id,
            username: otherParticipant.user.username,
            displayName: otherParticipant.user.displayName,
            avatar: decryptAvatarField(otherParticipant.user.avatar),
            status: visibleStatus(otherParticipant.user),
            lastSeen: visibleLastSeen(otherParticipant.user),
            deviceId: deviceMap.get(otherParticipant.user.id)?.toString() || '',
            needsSession: false,
          }]
        : [];

    // For favorites chat, always use the chat name
    const chatName = chat.type === 'FAVORITES'
      ? chat.name || 'Избранное'
      : chat.name || otherParticipant?.user.displayName || otherParticipant?.user.username || 'Unknown';

    return {
      id: chat.id,
      name: chatName,
      type: chat.type,
      avatar: decryptAvatarField(chat.avatar) || decryptAvatarField(otherParticipant?.user.avatar),
      description: chat.description,
      isGroup: chat.isGroup,
      isSystem: chat.type === 'SYSTEM', // Добавляем флаг системного чата
      otherParticipant: otherParticipant
        ? {
            userId: otherParticipant.user.id,
            username: otherParticipant.user.username,
            displayName: otherParticipant.user.displayName,
            avatar: decryptAvatarField(otherParticipant.user.avatar),
            status: visibleStatus(otherParticipant.user),
            lastSeen: visibleLastSeen(otherParticipant.user),
            deviceId: deviceMap.get(otherParticipant.user.id)?.toString() || '',
            needsSession: false,
          }
        : null,
      participants,
      lastMessage: lastMessage
        ? {
            id: lastMessage.id,
            content: lastMessage.content,
            textPreview: lastMessage.content
              ? lastMessage.content.substring(0, 50) +
                (lastMessage.content.length > 50 ? '...' : '')
              : '',
            type: lastMessage.type,
            senderId: lastMessage.authorId, // Используем senderId для консистентности с Message
            senderUsername: lastMessage.author.username,
            createdAt: lastMessage.createdAt,
          }
        : null,
      updatedAt: chat.updatedAt,
      unreadCount: unreadMap.get(chat.id) || 0,
      // Персональный мьют пользователя (notifications/mutes feature):
      // isMuted=true + mutedUntil=null → «навсегда», mutedUntil=ISO → «до времени»
      isMuted: muteMap.has(chat.id),
      mutedUntil: muteMap.get(chat.id)?.toISOString() ?? null,
      // GV2 private groups: 'ACTIVE' | 'PENDING' (invite awaiting accept)
      myStatus: myStatusMap.get(chat.id) ?? 'ACTIVE',
      // Персональный архив (chats feature): флаг на membership-строке
      // запросившего — другие участники его не видят.
      isArchived: archivedSet.has(chat.id),
      // Персональный пин (chats feature, #62): приковывает чат к верху
      // списка пользователя на всех его устройствах.
      isPinned: pinnedSet.has(chat.id),
    };
  });
}

export async function markAsRead({
  chatId,
  userId,
  messageIds,
}: MarkAsReadInput): Promise<MarkAsReadResult> {
  // Проверяем участие в чате
  const chatUser = await prisma.chatUser.findUnique({
    where: { chatId_userId: { chatId, userId } },
  });

  if (!chatUser) {
    throw new ChatError('Not a participant of this chat', 'NOT_PARTICIPANT', 403);
  }

  // Формируем условие поиска сообщений
  const whereClause: Prisma.MessageWhereInput = messageIds
    ? {
        id: { in: messageIds },
        chatId,
        authorId: { not: userId },
      }
    : {
        chatId,
        authorId: { not: userId },
        readStatuses: { none: { userId } },
      };

  const unreadMessages = await prisma.message.findMany({
    where: whereClause,
    select: { id: true, authorId: true },
  });

  if (unreadMessages.length === 0) {
    return {
      markedCount: 0,
      chatId,
      readAt: new Date().toISOString(),
      messageIds: [],
    };
  }

  const now = new Date();
  const markedMessageIds = unreadMessages.map((m) => m.id);

  // Создаём записи о прочтении
  await prisma.messageReadStatus.createMany({
    data: unreadMessages.map((m) => ({
      messageId: m.id,
      userId,
      readAt: now,
    })),
    skipDuplicates: true,
  });

  // Обновляем счётчик непрочитанных
  await prisma.chatUser.update({
    where: { chatId_userId: { chatId, userId } },
    data: {
      lastReadAt: now,
      unreadCount: 0,
    },
  });

  return {
    markedCount: markedMessageIds.length,
    chatId,
    readAt: now.toISOString(),
    messageIds: markedMessageIds,
  };
}
