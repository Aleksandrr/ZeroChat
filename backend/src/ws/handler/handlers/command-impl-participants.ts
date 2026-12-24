/**
 * participant.* command implementations.
 *
 * Extracted from command-handlers.ts (RULES.md §1.11): group
 * membership management (add/remove/role updates incl. atomic
 * ownership transfer).
 */
import type {
  ParticipantAddPayload,
  ParticipantRemovePayload,
  ParticipantRoleUpdatePayload,
  ParticipantAcceptPayload,
  ParticipantDeclinePayload,
  ParticipantBanPayload,
  ParticipantUnbanPayload,
} from '../../types.js';
import { prisma } from '../../../prisma/client.js';
import type { WebSocketManager } from '../../manager.js';
import { commandLogger } from './command-security.js';
import { cleanupPendingDataForUserInChat } from './command-helpers.js';
import { broadcastSystemEvent } from './command-events.js';

export async function addParticipant(payload: ParticipantAddPayload, issuerId: string, manager: WebSocketManager): Promise<{ added: boolean; status?: 'PENDING' | 'ACTIVE' }> {
  // GROUP-type guard: участник можно добавить только в GROUP/CHANNEL.
  // PRIVATE-чаты создаются через REST createPrivateChat, FAVOURITES/SYSTEM —
  // системные.
  const chat = await prisma.chat.findUnique({
    where: { id: payload.chatId },
    select: { type: true, memberAddAccess: true },
  });
  if (!chat) throw new Error('Чат не найден');
  if (!['GROUP', 'CHANNEL'].includes(chat.type)) {
    throw new Error('Участников можно добавлять только в групповой чат');
  }

  const chatUser = await prisma.chatUser.findUnique({
    where: { chatId_userId: { chatId: payload.chatId, userId: issuerId } },
    select: { role: true, status: true },
  });

  // GV2 memberAddAccess (feature 2026-12-23): the per-group access level
  // decides who may add members. Only ACTIVE members act at all.
  if (!chatUser || chatUser.status !== 'ACTIVE') {
    throw new Error('Только активные участники могут добавлять участников');
  }
  const issuerLevel =
    chatUser.role === 'OWNER' ? 3 : chatUser.role === 'ADMIN' ? 2 : 0;
  const requiredLevel =
    chat.memberAddAccess === 'OWNER_ONLY' ? 3
    : chat.memberAddAccess === 'ADMIN_AND_OWNER' ? 2
    : 0; // ALL_MEMBERS
  if (issuerLevel < requiredLevel) {
    throw new Error('Недостаточно прав для добавления участников в эту группу');
  }

  const existing = await prisma.chatUser.findUnique({
    where: { chatId_userId: { chatId: payload.chatId, userId: payload.userId } },
  });
  if (existing) throw new Error('Пользователь уже в чате');

  // GV2 ban list: banned users cannot be re-added until unbanned.
  const banned = await prisma.chatBan.findUnique({
    where: { chatId_userId: { chatId: payload.chatId, userId: payload.userId } },
  });
  if (banned) throw new Error('Пользователь забанен в этой группе');

  // GV2 pending members: an added user is PENDING until they accept
  // (participant.accept). Members listed at group creation are
  // pre-approved by the creator and start ACTIVE.
  await prisma.chatUser.create({
    data: {
      id: crypto.randomUUID(),
      chatId: payload.chatId,
      userId: payload.userId,
      role: payload.role ?? 'MEMBER',
      status: 'PENDING',
      joinedAt: new Date(),
    },
  });

  // F8: broadcast `system.participant_joined` to all current participants
  // (including the newly-added user — they need it to know they were
  // added, since their client doesn't otherwise get a notification
  // about their own addition). Best-effort: errors are logged inside
  // `broadcastSystemEvent` and don't fail the parent command.
  try {
    // Fetch the added user's username + all current participant IDs.
    const [addedUser, allParticipants] = await Promise.all([
      prisma.user.findUnique({
        where: { id: payload.userId },
        select: { username: true },
      }),
      prisma.chatUser.findMany({
        where: { chatId: payload.chatId },
        select: { userId: true },
      }),
    ]);

    if (addedUser) {
      // GV2: the user was INVITED (pending) — 'joined' fires only when
      // they accept (see acceptParticipantInvite).
      await broadcastSystemEvent(
        'system.participant_invited',
        {
          chatId: payload.chatId,
          userId: payload.userId,
          username: addedUser.username,
          invitedAt: Date.now(),
          inviterId: issuerId,
        },
        allParticipants.map(p => p.userId),
        manager,
      );
    }
  } catch (err) {
    commandLogger.error(
      {
        chatId: payload.chatId,
        addedUserId: payload.userId,
        issuerId,
        error: err instanceof Error ? err.message : String(err),
      },
      'addParticipant: failed to broadcast system.participant_invited',
    );
  }

  return { added: true, status: 'PENDING' };
}

export async function removeParticipant(payload: ParticipantRemovePayload, issuerId: string): Promise<{ removed: boolean }> {
  // GROUP-type guard
  const chat = await prisma.chat.findUnique({
    where: { id: payload.chatId },
    select: { type: true },
  });
  if (!chat) throw new Error('Чат не найден');
  if (!['GROUP', 'CHANNEL'].includes(chat.type)) {
    throw new Error('Участников можно исключать только из группового чата');
  }

  const chatUser = await prisma.chatUser.findUnique({
    where: { chatId_userId: { chatId: payload.chatId, userId: issuerId } },
    select: { role: true },
  });

  if (!chatUser || !['OWNER', 'ADMIN', 'MODERATOR'].includes(chatUser.role)) {
    throw new Error('Только владелец, админ или модератор может исключать участников');
  }

  // Ownership protection: никто не может исключить OWNER.
  // Владелец должен сначала передать ownership (см. updateParticipantRole),
  // либо удалить чат целиком (см. deleteChat).
  const targetRole = await prisma.chatUser.findUnique({
    where: { chatId_userId: { chatId: payload.chatId, userId: payload.userId } },
    select: { role: true },
  });
  if (!targetRole) throw new Error('Пользователь не является участником чата');
  if (targetRole.role === 'OWNER') {
    throw new Error('Владельца нельзя исключить — сначала передайте ownership другому участнику');
  }
  // Админ и модератор могут исключать только MEMBER (не другого
  // админа/модератора) — лестница зеркалит permissions.canRemoveParticipant
  // (итерация #56: MODERATOR получил право кика MEMBER-ов).
  if (['ADMIN', 'MODERATOR'].includes(chatUser.role) && targetRole.role !== 'MEMBER') {
    throw new Error('Админ и модератор могут исключать только обычных участников');
  }

  await prisma.chatUser.delete({
    where: { chatId_userId: { chatId: payload.chatId, userId: payload.userId } },
  });

  // Cleanup pending commands for the removed user — иначе когда их
  // другие устройства пользователя придут онлайн, они получат stale
  // events (message.edit/pin/etc.) для чата, в котором их уже нет.
  await cleanupPendingDataForUserInChat(payload.userId, payload.chatId);

  return { removed: true };
}

export async function updateParticipantRole(payload: ParticipantRoleUpdatePayload, issuerId: string): Promise<{ roleUpdated: boolean }> {
  // GROUP-type guard
  const chat = await prisma.chat.findUnique({
    where: { id: payload.chatId },
    select: { type: true },
  });
  if (!chat) throw new Error('Чат не найден');
  if (!['GROUP', 'CHANNEL'].includes(chat.type)) {
    throw new Error('Роли можно менять только в групповом чате');
  }

  const chatUser = await prisma.chatUser.findUnique({
    where: { chatId_userId: { chatId: payload.chatId, userId: issuerId } },
    select: { role: true },
  });

  if (!chatUser || chatUser.role !== 'OWNER') {
    throw new Error('Только владелец может изменять роли');
  }

  // Целевой пользователь должен быть участником.
  const targetChatUser = await prisma.chatUser.findUnique({
    where: { chatId_userId: { chatId: payload.chatId, userId: payload.userId } },
    select: { role: true },
  });
  if (!targetChatUser) throw new Error('Пользователь не является участником чата');

  // Ownership transfer logic:
  // - Если newRole === 'OWNER' — это передача ownership: текущий овнер
  //   становится ADMIN, целевой пользователь становится OWNER. Атомарно.
  // - Если targetUserRole === 'OWNER' и newRole !== 'OWNER' — отказ:
  //   нельзя понизить овнера напрямую, только через передачу.
  // - Иначе — обычное обновление роли.
  if (payload.newRole === 'OWNER') {
    // Передача ownership: атомарно повышаем target до OWNER и понижаем
    // текущего овнера (issuer) до ADMIN. Без транзакции может возникнуть
    // окно с двумя овнерами или нулем овнеров.
    await prisma.$transaction([
      prisma.chatUser.update({
        where: { chatId_userId: { chatId: payload.chatId, userId: payload.userId } },
        data: { role: 'OWNER' },
      }),
      prisma.chatUser.update({
        where: { chatId_userId: { chatId: payload.chatId, userId: issuerId } },
        data: { role: 'ADMIN' },
      }),
    ]);
    return { roleUpdated: true };
  }

  if (targetChatUser.role === 'OWNER') {
    throw new Error(
      'Нельзя изменить роль владельца напрямую — используйте передачу ownership (newRole: OWNER)',
    );
  }

  await prisma.chatUser.update({
    where: { chatId_userId: { chatId: payload.chatId, userId: payload.userId } },
    data: { role: payload.newRole },
  });

  return { roleUpdated: true };
}

// ==================== GV2 private groups (feature 2026-12-23) ====================
// Pending-member lifecycle + ban list. Mirrors Signal GroupsV2 semantics:
// an admin-invited member is PENDING and must accept before participating;
// banned members are blocked from every re-entry path until unbanned.

export async function acceptParticipantInvite(payload: ParticipantAcceptPayload, issuerId: string, manager: WebSocketManager): Promise<{ accepted: boolean }> {
  // Only the INVITED user themself can accept — the row must belong to
  // the issuer and be PENDING.
  const row = await prisma.chatUser.findUnique({
    where: { chatId_userId: { chatId: payload.chatId, userId: issuerId } },
    select: { status: true },
  });
  if (!row) throw new Error('Приглашение не найдено');
  if (row.status !== 'PENDING') throw new Error('Нет ожидающего приглашения в этой группе');

  await prisma.chatUser.update({
    where: { chatId_userId: { chatId: payload.chatId, userId: issuerId } },
    data: { status: 'ACTIVE', joinedAt: new Date() },
  });

  // Broadcast participant_joined — the moment the member actually joins.
  // The accepting client picks up group E2EE keys via group_sync / SKDM.
  try {
    const [acceptingUser, allParticipants] = await Promise.all([
      prisma.user.findUnique({ where: { id: issuerId }, select: { username: true } }),
      prisma.chatUser.findMany({
        where: { chatId: payload.chatId, status: 'ACTIVE' },
        select: { userId: true },
      }),
    ]);
    if (acceptingUser) {
      await broadcastSystemEvent(
        'system.participant_joined',
        {
          chatId: payload.chatId,
          userId: issuerId,
          username: acceptingUser.username,
          joinedAt: Date.now(),
        },
        allParticipants.map(p => p.userId),
        manager,
      );
    }
  } catch (err) {
    commandLogger.error(
      { chatId: payload.chatId, issuerId, error: err instanceof Error ? err.message : String(err) },
      'acceptParticipantInvite: failed to broadcast system.participant_joined',
    );
  }

  return { accepted: true };
}

export async function declineParticipantInvite(payload: ParticipantDeclinePayload, issuerId: string, manager: WebSocketManager): Promise<{ declined: boolean }> {
  const row = await prisma.chatUser.findUnique({
    where: { chatId_userId: { chatId: payload.chatId, userId: issuerId } },
    select: { status: true },
  });
  if (!row) throw new Error('Приглашение не найдено');
  if (row.status !== 'PENDING') throw new Error('Нет ожидающего приглашения в этой группе');

  await prisma.chatUser.delete({
    where: { chatId_userId: { chatId: payload.chatId, userId: issuerId } },
  });

  try {
    const [decliningUser, allParticipants] = await Promise.all([
      prisma.user.findUnique({ where: { id: issuerId }, select: { username: true } }),
      prisma.chatUser.findMany({
        where: { chatId: payload.chatId, status: 'ACTIVE' },
        select: { userId: true },
      }),
    ]);
    if (decliningUser) {
      await broadcastSystemEvent(
        'system.participant_left',
        {
          chatId: payload.chatId,
          userId: issuerId,
          username: decliningUser.username,
          leftAt: Date.now(),
          reason: 'left_voluntarily', // declined an invite = left before joining
        },
        allParticipants.map(p => p.userId),
        manager,
      );
    }
  } catch (err) {
    commandLogger.error(
      { chatId: payload.chatId, issuerId, error: err instanceof Error ? err.message : String(err) },
      'declineParticipantInvite: failed to broadcast system.participant_left',
    );
  }

  return { declined: true };
}

export async function banParticipant(payload: ParticipantBanPayload, issuerId: string, manager: WebSocketManager): Promise<{ banned: boolean }> {
  if (issuerId === payload.userId) throw new Error('Нельзя забанить самого себя');

  const chat = await prisma.chat.findUnique({
    where: { id: payload.chatId },
    select: { type: true },
  });
  if (!chat) throw new Error('Чат не найден');
  if (!['GROUP', 'CHANNEL'].includes(chat.type)) {
    throw new Error('Бан доступен только в групповых чатах');
  }

  const chatUser = await prisma.chatUser.findUnique({
    where: { chatId_userId: { chatId: payload.chatId, userId: issuerId } },
    select: { role: true, status: true },
  });
  if (!chatUser || chatUser.status !== 'ACTIVE' || !['OWNER', 'ADMIN', 'MODERATOR'].includes(chatUser.role)) {
    throw new Error('Только владелец, админ или модератор может банить');
  }

  const target = await prisma.chatUser.findUnique({
    where: { chatId_userId: { chatId: payload.chatId, userId: payload.userId } },
    select: { role: true, status: true },
  });

  // Ownership protection mirrors removeParticipant: nobody bans the OWNER.
  if (target?.role === 'OWNER') {
    throw new Error('Владельца нельзя забанить — сначала передайте ownership');
  }
  // ADMIN/MODERATOR may only ban MEMBERs (same ladder as removal).
  if (['ADMIN', 'MODERATOR'].includes(chatUser.role) && target && target.role !== 'MEMBER') {
    throw new Error('Админ и модератор могут банить только обычных участников');
  }

  // Remove membership (if any) + write the ban row atomically.
  await prisma.$transaction(async (tx) => {
    if (target) {
      await tx.chatUser.delete({
        where: { chatId_userId: { chatId: payload.chatId, userId: payload.userId } },
      });
    }
    await tx.chatBan.upsert({
      where: { chatId_userId: { chatId: payload.chatId, userId: payload.userId } },
      create: {
        id: crypto.randomUUID(),
        chatId: payload.chatId,
        userId: payload.userId,
        bannedById: issuerId,
        reason: payload.reason ?? null,
      },
      update: { bannedById: issuerId, reason: payload.reason ?? null, bannedAt: new Date() },
    });
  });

  // Cleanup pending commands so banned users don't receive stale events.
  await cleanupPendingDataForUserInChat(payload.userId, payload.chatId);

  try {
    const [bannedUser, allParticipants] = await Promise.all([
      prisma.user.findUnique({ where: { id: payload.userId }, select: { username: true } }),
      prisma.chatUser.findMany({
        where: { chatId: payload.chatId, status: 'ACTIVE' },
        select: { userId: true },
      }),
    ]);
    if (bannedUser) {
      await broadcastSystemEvent(
        'system.participant_left',
        {
          chatId: payload.chatId,
          userId: payload.userId,
          username: bannedUser.username,
          leftAt: Date.now(),
          reason: 'banned',
          removedBy: issuerId,
        },
        allParticipants.map(p => p.userId),
        manager,
      );
    }
  } catch (err) {
    commandLogger.error(
      { chatId: payload.chatId, bannedId: payload.userId, issuerId, error: err instanceof Error ? err.message : String(err) },
      'banParticipant: failed to broadcast system.participant_left',
    );
  }

  return { banned: true };
}

export async function unbanParticipant(payload: ParticipantUnbanPayload, issuerId: string, manager: WebSocketManager): Promise<{ unbanned: boolean }> {
  const chat = await prisma.chat.findUnique({
    where: { id: payload.chatId },
    select: { type: true },
  });
  if (!chat) throw new Error('Чат не найден');
  if (!['GROUP', 'CHANNEL'].includes(chat.type)) {
    throw new Error('Разбан доступен только в групповых чатах');
  }

  const chatUser = await prisma.chatUser.findUnique({
    where: { chatId_userId: { chatId: payload.chatId, userId: issuerId } },
    select: { role: true, status: true },
  });
  if (!chatUser || chatUser.status !== 'ACTIVE' || !['OWNER', 'ADMIN'].includes(chatUser.role)) {
    throw new Error('Только владелец или админ может разбанивать');
  }

  const deleted = await prisma.chatBan.deleteMany({
    where: { chatId: payload.chatId, userId: payload.userId },
  });
  if (deleted.count === 0) throw new Error('Пользователь не в списке банов');

  try {
    const allParticipants = await prisma.chatUser.findMany({
      where: { chatId: payload.chatId, status: 'ACTIVE' },
      select: { userId: true },
    });
    await broadcastSystemEvent(
      'system.participant_unbanned',
      {
        chatId: payload.chatId,
        userId: payload.userId,
        unbannedBy: issuerId,
        unbannedAt: Date.now(),
      },
      allParticipants.map(p => p.userId),
      manager,
    );
  } catch (err) {
    commandLogger.error(
      { chatId: payload.chatId, unbannedId: payload.userId, issuerId, error: err instanceof Error ? err.message : String(err) },
      'unbanParticipant: failed to broadcast system.participant_unbanned',
    );
  }

  return { unbanned: true };
}
