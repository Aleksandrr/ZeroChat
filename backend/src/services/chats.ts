/**
 * Chat Service - Бизнес-логика для управления чатами
 *
 * Включает:
 * - Создание приватных и групповых чатов
 * - Управление участниками
 * - Права доступа и роли
 * - Системные чаты
 */

import { prisma } from '../prisma/client.js';

// ==================== Constants ====================

export const CHAT_LIMITS = {
  MAX_CHATS_PER_USER: 1000,
  MAX_GROUP_NAME_LENGTH: 100,
  MAX_MESSAGE_LENGTH: 10000,
  MAX_PARTICIPANTS_IN_BATCH: 100,
  DEFAULT_INVITE_EXPIRY_HOURS: 24,
  MAX_INVITE_EXPIRY_HOURS: 168, // 7 days
} as const;

export const CHAT_CONSTANTS = {
  RATE_LIMIT_WINDOW: '1 minute',
  RATE_LIMIT_MAX: 20,
} as const;

// ==================== Types ====================

export type ChatRole = 'OWNER' | 'ADMIN' | 'MODERATOR' | 'MEMBER';
export type ChatType = 'PRIVATE' | 'GROUP' | 'CHANNEL' | 'SYSTEM' | 'FAVORITES';
export type HistoryAccess = 'ALL' | 'FROM_NOW' | 'NONE';


export interface ChatParticipant {
  userId: string;
  username: string;
  displayName?: string | null;
  avatar?: string | null;
  status?: string;
  lastSeen?: string | null;
  deviceId: string;
  needsSession: boolean;
  role?: ChatRole;
  joinedAt?: Date;
}

export interface ChatInfo {
  id: string;
  name?: string | null;
  type: ChatType;
  avatar?: string | null;
  isGroup: boolean;
  isSystem?: boolean;
  createdAt: Date;
  updatedAt: Date;
  createdById?: string | null;
  requireApproval?: boolean;
  historyAccess?: HistoryAccess;
  inviteCode?: string | null;
  inviteCodeExpiresAt?: Date | null;
  participants: ChatParticipant[];
}

export interface CreatePrivateChatInput {
  currentUserId: string;
  contactUsername: string;
}

export interface CreateGroupChatInput {
  currentUserId: string;
  name: string;
  participantUsernames: string[];
  requireApproval?: boolean | undefined;
  historyAccess?: HistoryAccess | undefined;
  avatar?: string | undefined;
  // GV2 access controls (feature 2026-12-23)
  attributesAccess?: 'OWNER_ONLY' | 'ADMIN_AND_OWNER' | 'ALL_MEMBERS' | undefined;
  memberAddAccess?: 'OWNER_ONLY' | 'ADMIN_AND_OWNER' | 'ALL_MEMBERS' | undefined;
  inviteLinkAccess?: 'ADMIN_AND_OWNER' | 'ALL_MEMBERS' | 'DISABLED' | undefined;
}

export interface MarkAsReadInput {
  chatId: string;
  userId: string;
  messageIds?: string[] | undefined;
}

export interface MarkAsReadResult {
  markedCount: number;
  chatId: string;
  readAt: string;
  messageIds: string[];
}

export interface InviteLinkResult {
  chatId: string;
  inviteCode: string;
  expiresAt: string;
  inviteUrl: string;
}

export interface JoinResult {
  chatId: string;
  chatName?: string | null;
  isNewChat: boolean;
  requiresApproval?: boolean;
  message: string;
}

// ==================== Errors ====================

export class ChatError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly statusCode: number = 400
  ) {
    super(message);
    this.name = 'ChatError';
  }
}

// ==================== Helper Functions ====================

/**
 * Проверить, достигнут ли лимит чатов у пользователя
 */
export async function checkChatLimit(userId: string): Promise<boolean> {
  const chatCount = await prisma.chatUser.count({
    where: { userId },
  });
  return chatCount < CHAT_LIMITS.MAX_CHATS_PER_USER;
}

/**
 * Получить роль пользователя в чате
 */
export async function getUserRole(
  chatId: string,
  userId: string
): Promise<ChatRole | null> {
  const chatUser = await prisma.chatUser.findUnique({
    where: { chatId_userId: { chatId, userId } },
    select: { role: true },
  });
  return (chatUser?.role as ChatRole) || null;
}

/**
 * Проверить, является ли пользователь участником чата
 */
export async function isChatParticipant(
  chatId: string,
  userId: string
): Promise<boolean> {
  // GV2 (feature 2026-12-23): PENDING members are not participants yet —
  // they cannot send messages, react, schedule or read until they accept.
  const chatUser = await prisma.chatUser.findUnique({
    where: { chatId_userId: { chatId, userId } },
    select: { status: true },
  });
  return !!chatUser && chatUser.status === 'ACTIVE';
}

// canChangeRoles / canRemoveParticipant (сервисные копии для REST-пути)
// удалены (#63): потребитель один — мёртвые REST-роуты участников;
// права живого WS-пути живут в ws/handler/permissions.ts.

// ==================== Chat Operations ====================

/**
 * Найти существующий приватный чат между двумя пользователями
 */
export async function findExistingPrivateChat(
  userId1: string,
  userId2: string
) {
  const existingChat = await prisma.chat.findFirst({
    where: {
      type: 'PRIVATE',
      isGroup: false,
      AND: [
        { chatUsers: { some: { userId: userId1 } } },
        { chatUsers: { some: { userId: userId2 } } },
      ],
    },
    include: {
      chatUsers: {
        include: {
          user: {
            select: {
              id: true,
              username: true,
              displayName: true,
              status: true,
              lastSeen: true,
            },
          },
        },
      },
      _count: { select: { chatUsers: true } },
    },
  });

  // Возвращаем только если это точно 1:1 чат (2 участника)
  if (existingChat && existingChat._count.chatUsers === 2) {
    return existingChat;
  }
  return null;
}

/**
 * Получить информацию об устройствах пользователя
 */
export async function getUserDevicesInfo(userId: string) {
  const [deviceKeys, devices] = await Promise.all([
    prisma.deviceKeys.findFirst({
      where: { userId },
      orderBy: { createdAt: 'desc' },
    }),
    prisma.device.findMany({
      where: { userId, isActive: true },
      select: { deviceId: true, signalDeviceId: true, name: true, type: true },
    }),
  ]);

  return {
    hasKeys: !!deviceKeys,
    devices,
    primaryDevice: devices[0] || null,
  };
}

/**
 * Создать новый приватный чат
 */

export async function createPrivateChat({
  currentUserId,
  contactUsername,
}: CreatePrivateChatInput): Promise<{
  chat: ChatInfo;
  isNew: boolean;
}> {
  // Проверяем лимит
  const withinLimit = await checkChatLimit(currentUserId);
  if (!withinLimit) {
    throw new ChatError(
      `Maximum chats limit reached (${CHAT_LIMITS.MAX_CHATS_PER_USER})`,
      'CHAT_LIMIT_REACHED',
      400
    );
  }

  // Находим контакт
  const contactUser = await prisma.user.findUnique({
    where: { username: contactUsername },
    select: {
      id: true,
      username: true,
      displayName: true,
      status: true,
      lastSeen: true,
    },
  });

  if (!contactUser) {
    throw new ChatError('User not found', 'USER_NOT_FOUND', 404);
  }

  // Проверяем, что не создаём чат с самим собой
  if (contactUser.id === currentUserId) {
    throw new ChatError('Cannot create chat with yourself', 'SELF_CHAT', 400);
  }

  // Проверяем существующий чат
  const existingChat = await findExistingPrivateChat(currentUserId, contactUser.id);
  if (existingChat) {
    const contactDevices = await getUserDevicesInfo(contactUser.id);
    
    const participants: ChatParticipant[] = existingChat.chatUsers.map((cu) => {
      const isContact = cu.userId === contactUser.id;
      return {
        userId: cu.user.id,
        username: cu.user.username,
        displayName: cu.user.displayName ?? null,
        status: cu.user.status.toLowerCase(),
        lastSeen: cu.user.lastSeen?.toISOString() ?? null,
        deviceId: isContact ? contactDevices.primaryDevice?.signalDeviceId?.toString() || '' : '',
        needsSession: isContact && !contactDevices.hasKeys,
      };
    });

    return {
      chat: {
        id: existingChat.id,
        type: 'PRIVATE',
        isGroup: false,
        createdAt: existingChat.createdAt,
        updatedAt: existingChat.updatedAt,
        participants,
      },
      isNew: false,
    };
  }

  // Получаем устройства контакта
  const contactDevices = await getUserDevicesInfo(contactUser.id);

  // Создаём чат
  const newChat = await prisma.chat.create({
    data: {
      type: 'PRIVATE',
      isGroup: false,
      createdById: currentUserId,
      chatUsers: {
        create: [
          { userId: currentUserId, role: 'OWNER' },
          { userId: contactUser.id, role: 'MEMBER' },
        ],
      },
    },
    include: {
      chatUsers: {
        include: {
          user: {
            select: {
              id: true,
              username: true,
              displayName: true,
              status: true,
              lastSeen: true,
            },
          },
        },
      },
    },
  });

  // Note: Initial message creation removed - messages are not stored on server
  // Clients handle initial messages locally via IndexedDB

  const needsSession = !contactDevices.hasKeys;
  const participants: ChatParticipant[] = newChat.chatUsers.map((cu) => {
    const isContact = cu.userId === contactUser.id;
    return {
      userId: cu.user.id,
      username: cu.user.username,
        displayName: cu.user.displayName ?? null,
      status: cu.user.status.toLowerCase(),
        lastSeen: cu.user.lastSeen?.toISOString() ?? null,
      deviceId: isContact ? contactDevices.primaryDevice?.signalDeviceId?.toString() || '' : '',
      needsSession: isContact && needsSession,
    };
  });

  return {
    chat: {
      id: newChat.id,
      type: 'PRIVATE',
      isGroup: false,
      createdAt: newChat.createdAt,
      updatedAt: newChat.updatedAt,
      participants,
    },
    isNew: true,
  };
}

/**
 * Получить информацию о чате
 */

// ==================== Re-exports (stable API surface) ====================
// Decomposed (RULES.md §1.11) into domain modules; importers keep using
// services/chats.js.

export {
  getChatById,
  getUserChats,
  markAsRead,
} from './chat-queries.js';
export {
  setUserChatMute,
  clearUserChatMute,
} from './chat-mutes.js';
export {
  createGroupChat,
  getGroupInfo,
  leaveGroup,
  deleteChat,
} from './chat-groups.js';
export {
  createInviteLink,
  joinByInvite,
  resetInviteLink,
  revokeInviteLink,
} from './chat-invites.js';
