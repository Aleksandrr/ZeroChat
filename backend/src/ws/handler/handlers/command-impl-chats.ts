/**
 * chat.* command implementations.
 *
 * Extracted from command-handlers.ts (RULES.md §1.11): chat lifecycle
 * (delete/leave/update) and per-user chat state (mute/pin/archive).
 */
import type {
  ChatDeletePayload,
  ChatLeavePayload,
  ChatUpdatePayload,
  ChatMutePayload,
  ChatUnmutePayload,
  ChatPinPayload,
  ChatUnpinPayload,
  ChatArchivePayload,
  ChatUnarchivePayload,
} from '../../types.js';
import { prisma } from '../../../prisma/client.js';
import { avatarValidationError, validateAvatar } from '../../../services/avatar-validation.js';
import { encryptAvatarField } from '../../../services/avatar-at-rest.js';
import { clearUserChatMute, setUserChatMute } from '../../../services/chats.js';
import { purgeChatCompletely } from '../../../services/chat-purge.js';
import { sanitizeGroupName } from '../../../utils/sanitize.js';
import { cleanupPendingDataForUserInChat, verifyChatParticipant } from './command-helpers.js';

export async function deleteChat(payload: ChatDeletePayload, issuerId: string): Promise<{ deleted: boolean; affectedUserIds: string[] }> {
  // Проверяем, что пользователь участник чата
  const chatUser = await prisma.chatUser.findUnique({
    where: { chatId_userId: { chatId: payload.chatId, userId: issuerId } },
    select: { role: true, chat: { select: { type: true } } },
  });

  if (!chatUser) {
    throw new Error('Вы не являетесь участником этого чата');
  }

  // Защита специальных чатов: FAVOURITES и SYSTEM нельзя удалить.
  // Они создаются автоматически и не имеют UI для удаления.
  if (['FAVORITES', 'SYSTEM'].includes(chatUser.chat.type)) {
    throw new Error('Этот чат нельзя удалить');
  }

  // Для групповых чатов требуются права OWNER/ADMIN
  if (chatUser.chat.type === 'GROUP' || chatUser.chat.type === 'CHANNEL') {
    if (!['OWNER', 'ADMIN'].includes(chatUser.role)) {
      throw new Error('Только владелец или админ может удалить групповой чат');
    }
  }
  // Для приватных чатов любой участник может удалить чат для всех

  // Единая тщательная очистка (директива 2026-09-23): сообщения, легаси-
  // файлы, E2EE-медиа-блобы (строки + диск), sender-keys, участники и сам
  // чат уходят одной транзакцией; блобы с диска — best-effort после неё.
  // Список участников собирается ДО удаления — broadcastCommandEvent
  // разнесёт событие обеим сторонам, их клиенты вычистят IndexedDB.
  const { affectedUserIds } = await purgeChatCompletely(payload.chatId);

  return { deleted: true, affectedUserIds };
}

export async function leaveChat(payload: ChatLeavePayload, issuerId: string): Promise<{ left: boolean; affectedUserIds: string[] }> {
  if (payload.userId !== issuerId) throw new Error('Нельзя выгнать другого через leaveChat');

  // Получаем тип чата и роль уходящего — нужны для guard-проверок.
  const chatWithRole = await prisma.chat.findUnique({
    where: { id: payload.chatId },
    select: {
      type: true,
      isGroup: true,
      chatUsers: {
        where: { userId: issuerId },
        select: { role: true },
      },
    },
  });

  if (!chatWithRole) throw new Error('Чат не найден');
  if (chatWithRole.chatUsers.length === 0) {
    throw new Error('Вы не являетесь участником этого чата');
  }

  // Защита специальных чатов: FAVOURITES и SYSTEM нельзя покинуть.
  if (['FAVORITES', 'SYSTEM'].includes(chatWithRole.type)) {
    throw new Error('Этот чат нельзя покинуть');
  }

  const issuerRole = chatWithRole.chatUsers[0]!.role;

  // Capture all chat participants BEFORE deleting the issuer's ChatUser
  // row — otherwise broadcastCommandEvent won't find the issuer in
  // chatUsers and their OTHER devices won't receive the leave event.
  const allParticipants = await prisma.chatUser.findMany({
    where: { chatId: payload.chatId },
    select: { userId: true },
  });
  const affectedUserIds = allParticipants.map(p => p.userId);
  // Ensure the issuer is included (they may already be in the list).
  if (!affectedUserIds.includes(issuerId)) {
    affectedUserIds.push(issuerId);
  }

  // Ownership protection: OWNER не может покинуть GROUP-чат напрямую.
  // Если участников ≥2 — овнер должен сначала передать ownership (тогда
  // он перестанет быть овнером и сможет уйти). Если остался один —
  // удаляем чат целиком (нечего покидать).
  if (issuerRole === 'OWNER' && chatWithRole.isGroup) {
    const remainingCount = allParticipants.length;
    if (remainingCount > 1) {
      throw new Error(
        'Владелец не может покинуть группу — сначала передайте ownership другому участнику',
      );
    }
    // Один участник — просто удаляем чат целиком.
    await prisma.chat.delete({ where: { id: payload.chatId } });
    return { left: true, affectedUserIds };
  }

  await prisma.chatUser.delete({
    where: { chatId_userId: { chatId: payload.chatId, userId: issuerId } },
  });

  // Если после выхода участников не осталось — удаляем чат.
  if (chatWithRole.isGroup) {
    const remainingUsers = await prisma.chatUser.count({ where: { chatId: payload.chatId } });
    if (remainingUsers === 0) {
      await prisma.chat.delete({ where: { id: payload.chatId } });
    }
  }

  // Cleanup pending commands for the leaving user — иначе их другие
  // устройства получат stale events для чата, который они покинули.
  await cleanupPendingDataForUserInChat(issuerId, payload.chatId);

  return { left: true, affectedUserIds };
}

export async function updateChat(payload: ChatUpdatePayload, issuerId: string): Promise<{ updated: boolean }> {
  // Только GROUP/CHANNEL-чаты можно редактировать (rename/avatar/description).
  // PRIVATE получает имя из участников, FAVOURITES/SYSTEM защищены.
  const chat = await prisma.chat.findUnique({
    where: { id: payload.chatId },
    select: { type: true },
  });
  if (!chat) throw new Error('Чат не найден');
  if (!['GROUP', 'CHANNEL'].includes(chat.type)) {
    throw new Error('Этот чат нельзя редактировать');
  }

  const chatUser = await prisma.chatUser.findUnique({
    where: { chatId_userId: { chatId: payload.chatId, userId: issuerId } },
    select: { role: true },
  });

  if (!chatUser || !['OWNER', 'ADMIN'].includes(chatUser.role)) {
    throw new Error('Только владелец или админ может изменять настройки чата');
  }

  // Input normalization (audit rec. P1-1): the chat title is free text —
  // NFKC + strip control/zero-width/bidi/angle-bracket characters before
  // storing. A rename that sanitizes to empty is rejected, not stored.
  const updates = { ...payload.updates };
  if (typeof updates.name === 'string') {
    const cleanName = sanitizeGroupName(updates.name);
    if (!cleanName) throw new Error('Некорректное название чата');
    updates.name = cleanName;
  }

  // Avatar system: data-URI with magic-byte + size validation; '' clears.
  // At-rest: valid avatars are stored ENCRYPTED (avatar-at-rest) — a DB
  // dump alone must not reveal group images. The command_event echo
  // carries the ORIGINAL plaintext payload, so participants still
  // receive the data-URI they can render directly.
  if (updates.avatar !== undefined) {
    if (updates.avatar === '') {
      updates.avatar = null;
    } else {
      const check = validateAvatar(updates.avatar);
      if (!check.ok && check.reason !== 'empty') {
        throw new Error(avatarValidationError(check.reason));
      }
      updates.avatar = check.ok ? encryptAvatarField(check.dataUri) : null;
    }
  }

  // ==================== GV2 access controls (feature 2026-12-23) ====================
  // attributesAccess / memberAddAccess / inviteLinkAccess are the GV2
  // "attributes" right: OWNER-only to change, independent of the
  // (per-group) attributesAccess level that gates profile edits.
  const hasAccessUpdates =
    updates.attributesAccess !== undefined ||
    updates.memberAddAccess !== undefined ||
    updates.inviteLinkAccess !== undefined;
  if (hasAccessUpdates) {
    if (chatUser.role !== 'OWNER') {
      throw new Error('Изменять права доступа группы может только владелец');
    }
  }
  const chatUpdateData: Record<string, unknown> = { ...updates };
  delete chatUpdateData['attributesAccess'];
  delete chatUpdateData['memberAddAccess'];
  delete chatUpdateData['inviteLinkAccess'];

  await prisma.chat.update({
    where: { id: payload.chatId },
    data: chatUpdateData as never,
  });
  if (hasAccessUpdates) {
    await prisma.chat.update({
      where: { id: payload.chatId },
      data: {
        ...(updates.attributesAccess !== undefined ? { attributesAccess: updates.attributesAccess } : {}),
        ...(updates.memberAddAccess !== undefined ? { memberAddAccess: updates.memberAddAccess } : {}),
        ...(updates.inviteLinkAccess !== undefined ? { inviteLinkAccess: updates.inviteLinkAccess } : {}),
      },
    });
  }

  return { updated: true };
}

export async function muteChat(payload: ChatMutePayload, issuerId: string): Promise<{ muted: boolean; mutedUntil: string | null }> {
  // Per-user mute persistence (notifications/mutes feature). The service
  // checks chat membership itself (NOT_PARTICIPANT otherwise).
  const mutedUntil = payload.mutedUntil ? new Date(payload.mutedUntil) : null;
  if (Number.isNaN(mutedUntil?.getTime() ?? 0)) {
    throw new Error('Invalid mutedUntil datetime');
  }
  return setUserChatMute(issuerId, payload.chatId, mutedUntil);
}

export async function unmuteChat(payload: ChatUnmutePayload, issuerId: string): Promise<{ unmuted: boolean }> {
  // Idempotent: deleting a missing mute is a no-op (service checks membership).
  return clearUserChatMute(issuerId, payload.chatId);
}

export async function pinChat(payload: ChatPinPayload, issuerId: string): Promise<{ pinned: boolean }> {
  // Per-user пин (директива 2026-09-24): флаг живёт на membership-строке
  // инициатора — как архив, это приватное состояние одного пользователя
  // (broadcast только на другие устройства инициатора — PER_USER_COMMANDS).
  await verifyChatParticipant(payload.chatId, issuerId);
  await prisma.chatUser.update({
    where: { chatId_userId: { chatId: payload.chatId, userId: issuerId } },
    data: { isPinned: true },
  });
  return { pinned: true };
}

export async function unpinChat(payload: ChatUnpinPayload, issuerId: string): Promise<{ unpinned: boolean }> {
  await verifyChatParticipant(payload.chatId, issuerId);
  await prisma.chatUser.update({
    where: { chatId_userId: { chatId: payload.chatId, userId: issuerId } },
    data: { isPinned: false },
  });
  return { unpinned: true };
}

export async function archiveChat(payload: ChatArchivePayload, issuerId: string): Promise<{ archived: boolean }> {
  // Per-user архив (директива 2026-09-23): флаг живёт на membership-строке
  // инициатора — как мьюты, это приватное состояние одного пользователя и
  // оно не должно утекать другим участникам (broadcast идёт только на
  // другие устройства инициатора — PER_USER_COMMANDS).
  await verifyChatParticipant(payload.chatId, issuerId);
  await prisma.chatUser.update({
    where: { chatId_userId: { chatId: payload.chatId, userId: issuerId } },
    data: { isArchived: true },
  });
  return { archived: true };
}

export async function unarchiveChat(payload: ChatUnarchivePayload, issuerId: string): Promise<{ unarchived: boolean }> {
  await verifyChatParticipant(payload.chatId, issuerId);
  await prisma.chatUser.update({
    where: { chatId_userId: { chatId: payload.chatId, userId: issuerId } },
    data: { isArchived: false },
  });
  return { unarchived: true };
}
