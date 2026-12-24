/**
 * Group chat operations: creation, membership, roles, leaving, deletion.
 * Extracted from services/chats.ts (RULES.md §1.11).
 */
import { prisma } from '../prisma/client.js';
import { decryptAvatarField, encryptAvatarField } from './avatar-at-rest.js';
import { purgeChatCompletely } from './chat-purge.js';
import { visibleStatus } from '../utils/presence-privacy.js';
// F8: `wsManager` is a live binding — it's `undefined` at module-eval
// time (because ws/index.ts hasn't run setupWebSocketRoutes yet) but
// populated by the time any HTTP route handler calls createGroupChat.
// `broadcastSystemEvent` accepts `manager: WebSocketManager | null`
// and gracefully degrades to "store as pending" for offline delivery
// when manager is null/undefined.
import { wsManager } from '../ws/index.js';
import { broadcastSystemEvent } from '../ws/handler/handlers/command-handlers.js';
import {
  CHAT_LIMITS,
  ChatError,
  checkChatLimit,
} from './chats.js';
import type {
  ChatInfo,
  ChatRole,
  CreateGroupChatInput,
  HistoryAccess,
} from './chats.js';

// ==================== Group Chat Operations ====================

/**
 * Создать групповой чат
 */
export async function createGroupChat({
  currentUserId,
  name,
  participantUsernames,
  requireApproval = false,
  historyAccess = 'ALL',
  avatar,
  attributesAccess = 'ADMIN_AND_OWNER',
  memberAddAccess = 'ADMIN_AND_OWNER',
  inviteLinkAccess = 'ADMIN_AND_OWNER',
}: CreateGroupChatInput): Promise<ChatInfo> {
  // Проверяем лимит
  const withinLimit = await checkChatLimit(currentUserId);
  if (!withinLimit) {
    throw new ChatError(
      `Maximum chats limit reached (${CHAT_LIMITS.MAX_CHATS_PER_USER})`,
      'CHAT_LIMIT_REACHED',
      400
    );
  }

  // Находим пользователей
  const users = await prisma.user.findMany({
    where: { username: { in: participantUsernames } },
    select: { id: true, username: true },
  });

  const foundUsernames = users.map((u) => u.username);
  const notFound = participantUsernames.filter((u) => !foundUsernames.includes(u));
  if (notFound.length > 0) {
    throw new ChatError(`Users not found: ${notFound.join(', ')}`, 'USERS_NOT_FOUND', 404);
  }

  // Создаём группу
  const group = await prisma.chat.create({
    data: {
      name,
      type: 'GROUP',
      isGroup: true,
      // At-rest: group avatars are stored encrypted (avatar-at-rest).
      avatar: avatar ? encryptAvatarField(avatar) : null,
      requireApproval,
      historyAccess,
      // GV2 access controls (feature 2026-12-23)
      attributesAccess,
      memberAddAccess,
      inviteLinkAccess,
      createdById: currentUserId,
      chatUsers: {
        create: [
          { userId: currentUserId, role: 'OWNER' },
          ...users
            .filter((u) => u.id !== currentUserId)
            .map((u) => ({ userId: u.id, role: 'MEMBER' as const })),
        ],
      },
    },
    include: {
      chatUsers: {
        include: {
          user: {
            select: { id: true, username: true, displayName: true, avatar: true },
          },
        },
      },
    },
  });

  // F8: broadcast `system.chat_created` to all participants (including
  // the creator). Best-effort — failures are logged inside
  // `broadcastSystemEvent` and don't fail the createGroupChat call.
  // We pass `wsManager` directly (may be undefined during cold-start
  // testing — broadcastSystemEvent handles null gracefully by always
  // storing as pending command, which the clients will pick up on
  // next reconnect).
  try {
    const creator = await prisma.user.findUnique({
      where: { id: currentUserId },
      select: { username: true },
    });
    if (creator) {
      const participantIds = group.chatUsers.map(cu => cu.user.id);
      await broadcastSystemEvent(
        'system.chat_created',
        {
          chatId: group.id,
          chatType: 'GROUP',
          name: group.name ?? undefined,
          createdBy: {
            userId: currentUserId,
            username: creator.username,
          },
          createdAt: Date.now(),
        },
        participantIds,
        wsManager ?? null,
      );
    }
  } catch (err) {
    // Don't fail the createGroupChat call if the system-event
    // broadcast fails — the chat itself is already created and the
    // HTTP response should still return success.
    console.error('[createGroupChat] F8: failed to broadcast system.chat_created:', err);
  }

  return {
    id: group.id,
    name: group.name,
    type: 'GROUP',
    isGroup: true,
    createdAt: group.createdAt,
    updatedAt: group.updatedAt,
    createdById: group.createdById,
    requireApproval: group.requireApproval,
    historyAccess: group.historyAccess as HistoryAccess,
    avatar: decryptAvatarField(group.avatar),
    participants: group.chatUsers.map((cu) => ({
      userId: cu.user.id,
      username: cu.user.username,
        displayName: cu.user.displayName ?? null,
      avatar: decryptAvatarField(cu.user.avatar),
      status: 'offline',
      deviceId: '',
      needsSession: false,
      role: cu.role as ChatRole,
      joinedAt: cu.joinedAt,
    })),
  };
}

/**
 * Получить информацию о группе
 */
export async function getGroupInfo(chatId: string, userId: string) {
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
              showOnlineStatus: true,
            },
          },
        },
      },
      createdBy: { select: { id: true, username: true } },
    },
  });

  if (!chat) {
    throw new ChatError('Chat not found', 'CHAT_NOT_FOUND', 404);
  }

  // SECURITY: participation is checked BEFORE the isGroup kind check —
  // otherwise a foreign user probing random chatIds learns both that the
  // chat exists and that it is a private 1:1 chat (400 vs 403 oracle).
  // Order: unknown id → 404, foreign user → 403, wrong kind → 400.
  // GV2: PENDING invitees may view the group info of the group they were
  // invited to (they need it to decide), but only ACTIVE members get the
  // ban list.
  const myMembership = chat.chatUsers.find((cu) => cu.userId === userId);
  if (!myMembership) {
    throw new ChatError('Access denied', 'ACCESS_DENIED', 403);
  }

  if (!chat.isGroup) {
    throw new ChatError('Chat is not a group', 'NOT_A_GROUP', 400);
  }

  const isActive = myMembership.status === 'ACTIVE';
  const isAdminLike = isActive && ['OWNER', 'ADMIN'].includes(myMembership.role);

  // GV2 ban list: visible to admins only.
  let bannedMembers: Array<{
    userId: string;
    username: string;
    bannedById: string;
    reason: string | null;
    bannedAt: Date;
  }> = [];
  if (isAdminLike) {
    const bans = await prisma.chatBan.findMany({
      where: { chatId: chat.id },
      include: { user: { select: { id: true, username: true } } },
      orderBy: { bannedAt: 'desc' },
    });
    bannedMembers = bans.map((b) => ({
      userId: b.user.id,
      username: b.user.username,
      bannedById: b.bannedById,
      reason: b.reason,
      bannedAt: b.bannedAt,
    }));
  }

  const serializeMember = (cu: (typeof chat.chatUsers)[number]) => ({
    userId: cu.user.id,
    username: cu.user.username,
    displayName: cu.user.displayName,
    avatar: decryptAvatarField(cu.user.avatar),
    // Presence privacy: hidden members are indistinguishable from
    // OFFLINE (this serializer keeps the raw enum casing).
    status: visibleStatus(cu.user),
    role: cu.role,
    joinedAt: cu.joinedAt,
    // GV2 member lifecycle
    memberStatus: cu.status,
  });

  return {
    id: chat.id,
    name: chat.name,
    avatar: decryptAvatarField(chat.avatar),
    description: chat.description,
    isGroup: chat.isGroup,
    requireApproval: chat.requireApproval,
    historyAccess: chat.historyAccess,
    createdAt: chat.createdAt,
    createdBy: { id: chat.createdBy.id, username: chat.createdBy.username },
    inviteCode: chat.inviteCode,
    inviteCodeExpiresAt: chat.inviteCodeExpiresAt,
    // ==================== GV2 private groups (feature 2026-12-23) ====================
    // Access controls (who may edit profile / add members / operate the
    // invite link) + my own status so the client can render the
    // accept/decline banner for PENDING invitees.
    attributesAccess: chat.attributesAccess,
    memberAddAccess: chat.memberAddAccess,
    inviteLinkAccess: chat.inviteLinkAccess,
    inviteLinkRevokedAt: chat.inviteLinkRevokedAt,
    myStatus: myMembership.status,
    participants: chat.chatUsers.filter((cu) => cu.status === 'ACTIVE').map(serializeMember),
    pendingParticipants: chat.chatUsers.filter((cu) => cu.status === 'PENDING').map(serializeMember),
    bannedMembers,
  };
}

// addParticipants / removeParticipant / updateParticipantRole (REST-сервис)
// удалены (#63): единственными потребителями были мёртвые REST-роуты
// /chats/:chatId/participants*; живой путь — WS command-impl-participants.

/**
 * Покинуть группу
 */
export async function leaveGroup(chatId: string, userId: string): Promise<void> {
  const chat = await prisma.chat.findUnique({
    where: { id: chatId },
    include: { chatUsers: true },
  });

  if (!chat || !chat.isGroup) {
    throw new ChatError('Group not found', 'GROUP_NOT_FOUND', 404);
  }

  // Запрет выхода из чата избранного
  if (chat.type === 'FAVORITES') {
    throw new ChatError(
      'Cannot leave favorites chat',
      'FAVORITES_PROTECTED',
      403
    );
  }

  const currentUserRole = chat.chatUsers.find((cu) => cu.userId === userId)?.role;

  if (currentUserRole === 'OWNER') {
    throw new ChatError(
      'Owner cannot leave. Transfer ownership or delete the group.',
      'OWNER_CANNOT_LEAVE',
      400
    );
  }

  await prisma.chatUser.deleteMany({
    where: { chatId, userId },
  });
}

/**
 * Удалить чат (REST DELETE /chats/:chatId)
 *
 * Директива 2026-09-23 «чат должен удаляться у обоих, с вложениями и
 * сообщениями окончательно»: права выровнены с WS-командой `chat.delete`
 * (приватный — любой участник; группа/канал — OWNER/ADMIN), а очистка
 * делегирована общей purge-рутине (сообщения, легаси-файлы, E2EE-медиа-
 * блобы с диска, sender-keys, участники, чат).
 *
 * Запрещено для чатов избранного и системных чатов.
 */
export async function deleteChat(
  chatId: string,
  userId: string
): Promise<void> {
  const chat = await prisma.chat.findUnique({
    where: { id: chatId },
    include: { chatUsers: true },
  });

  if (!chat) {
    throw new ChatError('Chat not found', 'CHAT_NOT_FOUND', 404);
  }

  // Запрет удаления чата избранного
  if (chat.type === 'FAVORITES') {
    throw new ChatError(
      'Cannot delete favorites chat',
      'FAVORITES_PROTECTED',
      403
    );
  }

  // Запрет удаления системного чата
  if (chat.type === 'SYSTEM') {
    throw new ChatError(
      'Cannot delete system chat',
      'SYSTEM_PROTECTED',
      403
    );
  }

  // Права — как у WS-команды chat.delete: приватный удаляет любой
  // участник, группу/канал — только OWNER/ADMIN.
  const membership = chat.chatUsers.find((cu) => cu.userId === userId);
  if (!membership) {
    throw new ChatError(
      'You are not a participant of this chat',
      'NOT_PARTICIPANT',
      403
    );
  }
  const isGroupLike = chat.type === 'GROUP' || chat.type === 'CHANNEL';
  if (isGroupLike && membership.role !== 'OWNER' && membership.role !== 'ADMIN') {
    throw new ChatError(
      'Only owner or admin can delete the chat',
      'INSUFFICIENT_PERMISSIONS',
      403
    );
  }

  await purgeChatCompletely(chatId);
}
