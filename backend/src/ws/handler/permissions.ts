import { prisma } from '../../prisma/client.js';
import { logger } from '../../utils/logger.js';
import type { CommandPayload } from '../types.js';

/**
 * Поля payload, которые читает диспетчер прав. Извлекаются через
 * `in`-сужение из union `CommandPayload` — без any и без кастов.
 */
interface PermissionFields {
  messageId?: string;
  chatId?: string;
  userId?: string;
  clearFor?: 'me' | 'everyone';
  deleteForEveryone?: boolean;
}

function permissionFields(payload: CommandPayload): PermissionFields {
  const fields: PermissionFields = {};
  if ('messageId' in payload) fields.messageId = payload.messageId;
  if ('chatId' in payload) fields.chatId = payload.chatId;
  if ('userId' in payload) fields.userId = payload.userId;
  if ('clearFor' in payload) fields.clearFor = payload.clearFor;
  if ('deleteForEveryone' in payload) fields.deleteForEveryone = payload.deleteForEveryone;
  return fields;
}

/**
 * Проверяет, имеет ли пользователь право на выполнение команды
 */
export async function checkPermission(
  userId: string,
  command: string,
  payload: CommandPayload
): Promise<boolean> {
  const f = permissionFields(payload);
  try {
    switch (command) {
         case 'message.delete':
           return await canDeleteMessage(userId, f.messageId ?? '', f.chatId ?? '', f.deleteForEveryone ?? false);
         case 'message.edit':
           return await canEditMessage(userId, f.messageId ?? '', f.chatId ?? '');
         case 'message.pin':
           return await canPinMessage(userId, f.chatId ?? '');
         case 'message.unpin':
           return await canUnpinMessage(userId, f.chatId ?? '');
         case 'message.react':
           return await canReactMessage(userId, f.chatId ?? '', f.userId ?? '');
         case 'message.unreact':
           return await canUnreactMessage(userId, f.chatId ?? '', f.userId ?? '');
         case 'message.schedule':
           // The handler re-verifies membership + recipient participation
           // (private) and bounds; permission layer only needs the gate.
           return await isChatParticipant(f.chatId ?? '', userId);
         case 'message.schedule_cancel':
           // Cancel is restricted to the AUTHOR in the handler (the row's
           // senderId must match the issuer) — membership here is the gate.
           return await isChatParticipant(f.chatId ?? '', userId);
         case 'chat.delete':
           return await canDeleteChat(userId, f.chatId ?? '');
      case 'chat.leave':
        return await canLeaveChat(userId, f.chatId ?? '', f.userId ?? '');
      case 'chat.update':
        return await canUpdateChat(userId, f.chatId ?? '');
      case 'participant.add':
        return await canAddParticipant(userId, f.chatId ?? '');
      case 'participant.remove':
        return await canRemoveParticipant(userId, f.chatId ?? '', f.userId ?? '');
      case 'participant.role_update':
        return await canUpdateParticipantRole(userId, f.chatId ?? '', f.userId ?? '');
      // ==================== GV2 private groups (feature 2026-12-23) ====================
      case 'participant.accept':
      case 'participant.decline':
        // Only the invited user themself may accept/decline; the handler
        // verifies the PENDING row belongs to the issuer (same pattern as
        // folder.* commands: ownership check in the executor).
        return true;
      case 'participant.ban':
        return await canBanParticipant(userId, f.chatId ?? '', f.userId ?? '');
      case 'participant.unban':
        return await canUnbanParticipant(userId, f.chatId ?? '');
      case 'system.clear_chat':
        return await canClearChat(userId, f.chatId ?? '', f.clearFor ?? 'me');
      // system.export_chat / system.report_message removed (directive
      // 2026-09-24, #62): client-side export, no moderation inbox.

      // ==================== Per-user commands ====================
      // These mutate ONLY the issuer's own state (mute/archive/pin state,
      // folders) and never touch other participants. The executeCommand
      // handlers re-verify ownership of the specific folder/chat, so the
      // permission layer just needs "is a logged-in user".
      // Previously they fell through to `default: false`, which made every
      // folder/mute/pin command fail with "Недостаточно прав".
      case 'chat.mute':
      case 'chat.unmute':
      case 'chat.pin':
      case 'chat.unpin':
      case 'chat.archive':
      case 'chat.unarchive':
        return await isChatParticipant(f.chatId ?? '', userId);
      case 'folder.create':
        return true; // creates a folder owned by the issuer
      case 'folder.update':
      case 'folder.delete':
      case 'folder.add_chat':
      case 'folder.remove_chat':
      case 'folder.reorder':
        // Handlers verify the folder belongs to the issuer (userId mismatch
        // → "Папка не найдена или доступ запрещен"), which is the real check.
        return true;
      case 'media.delivery_refused':
        // Отказ хранилища может слать только участник чата, к которому
        // относится вложение; адресат уведомления (payload.userId)
        // проверять не нужно — событие лишь ретранслируется ему.
        return await isChatParticipant(f.chatId ?? '', userId);

       default:
         // Unknown commands are denied by default
         return false;
    }
    } catch (error) {
      logger.error({ err: error }, '[Permission] Error checking permission');
      return false;
    }
}

/**
 * Получает роль пользователя в чате
 */
export async function getUserRoleInChat(
  chatId: string,
  userId: string
): Promise<string | null> {
  const chatUser = await prisma.chatUser.findUnique({
    where: { chatId_userId: { chatId, userId } },
    select: { role: true },
  });
  
  return chatUser?.role ?? null;
}

/**
 * Проверяет, является ли пользователь участником чата
 */
import { isChatParticipant } from '../../services/chats.js';
// Re-export for external callers that import from permissions.ts
export { isChatParticipant };

/**
 * Проверяет, может ли пользователь удалить сообщение
 *
 * deleteForMe: личное действие автора — достаточно участия в чате
 * (эхо синхронизируется только с другими устройствами issuer).
 *
 * deleteForEveryone (модерация, итерация #56):
 * - PRIVATE: любой участник — авторство проверяют получатели после
 *   расшифровки (isIssuerMessageAuthor на клиенте), сервер видит только
 *   E2EE-конверт.
 * - GROUP/CHANNEL: сервер авторитетен только для PENDING-строк
 *   (offline-очередь): своё сообщение — любому; чужое — MODERATOR/ADMIN/
 *   OWNER (телеграм-подобная плоская модерация: сообщения OWNER защищены —
 *   кроме него самого). DELIVERED-сообщения на сервере не хранятся —
 *   проверка остаётся за получателями по server-enriched issuer.chatRole
 *   (см. broadcastCommandEvent). Единство правила: UI (MessageBubble) и
 *   приёмная сторона (ws-command-message-ops) используют ту же семантику.
 * Строка должна принадлежать указанному chatId (IDOR-защита).
 */
export async function canDeleteMessage(
  userId: string,
  messageId: string,
  chatId: string,
  deleteForEveryone: boolean
): Promise<boolean> {
  if (!await isChatParticipant(chatId, userId)) return false;
  if (!deleteForEveryone) return true;

  const chatUser = await prisma.chatUser.findUnique({
    where: { chatId_userId: { chatId, userId } },
    select: { role: true, chat: { select: { type: true } } },
  });
  if (!chatUser) return false;

  // Приватные чаты: авторство верифицируют получатели (E2EE).
  if (!['GROUP', 'CHANNEL'].includes(chatUser.chat.type)) return true;

  // Pending-строка (offline-очередь): сервер знает authorId и может
  // применить лестницу. Delivered-сообщения не хранятся — решают
  // получатели (issuer.chatRole + локальная копия сообщения).
  const pendingMsg = await prisma.message.findUnique({
    where: { id: messageId },
    select: { authorId: true, chatId: true },
  });
  if (!pendingMsg) return true;
  // IDOR: строка должна принадлежать чату из payload.
  if (pendingMsg.chatId !== chatId) return false;
  // Своё сообщение можно удалить любому участнику.
  if (pendingMsg.authorId === userId) return true;

  // Чужая pending-строка — модерационная плоская модель: MODERATOR/ADMIN/
  // OWNER могут удалять любые чужие, КРОМЕ сообщений OWNER (владелец
  // неприкосновенен — как и при исключении из чата).
  if (['OWNER', 'ADMIN', 'MODERATOR'].includes(chatUser.role)) {
    if (chatUser.role === 'OWNER') return true;
    const authorRole = await getUserRoleInChat(chatId, pendingMsg.authorId);
    return authorRole !== 'OWNER';
  }
  return false;
}

/**
 * Проверяет, может ли пользователь редактировать сообщение
 *
 * Note: Delivered messages are not stored on server, only pending messages (offline queue).
 * This check only verifies chat participation, as message ownership is validated client-side.
 * Editing is a client-side operation - server only broadcasts the edit command.
 */
export async function canEditMessage(
  userId: string,
  _messageId: string,
  chatId: string
): Promise<boolean> {
  // Only require chat participation - message ownership is client-side responsibility
  return await isChatParticipant(chatId, userId);
}

/**
 * Проверяет, может ли пользователь удалить чат
 *
 * Для приватных чатов любой участник может удалить чат для всех.
 * Для групповых/каналов требуются права OWNER или ADMIN.
 * FAVOURITES и SYSTEM чаты удалить нельзя (они создаются автоматически).
 */
export async function canDeleteChat(
  userId: string,
  chatId: string
): Promise<boolean> {
  // Проверяем участие в чате
  const chatUser = await prisma.chatUser.findUnique({
    where: { chatId_userId: { chatId, userId } },
    select: { role: true, chat: { select: { type: true } } },
  });

  if (!chatUser) return false;

  // FAVOURITES и SYSTEM нельзя удалить
  if (['FAVORITES', 'SYSTEM'].includes(chatUser.chat.type)) return false;

  // Для приватных чатов любой участник может удалить
  if (chatUser.chat.type === 'PRIVATE') {
    return true;
  }

  // Для групповых/каналов требуются права OWNER или ADMIN
  return ['OWNER', 'ADMIN'].includes(chatUser.role);
}

/**
 * Проверяет, может ли пользователь выйти из чата
 *
 * Защита специальных чатов: FAVOURITES и SYSTEM нельзя покинуть.
 * Приватные чаты покинуть можно (другой участник останется в чате один).
 * Групповые — можно (с проверкой ownership-transfer в command-handler).
 */
export async function canLeaveChat(
  userId: string,
  chatId: string,
  leavingUserId: string
): Promise<boolean> {
  // Пользователь может выйти только сам
  if (userId !== leavingUserId) return false;

  const chatUser = await prisma.chatUser.findUnique({
    where: { chatId_userId: { chatId, userId } },
    select: { chat: { select: { type: true } } },
  });

  if (!chatUser) return false;

  // FAVOURITES и SYSTEM покинуть нельзя
  if (['FAVORITES', 'SYSTEM'].includes(chatUser.chat.type)) return false;

  return true;
}

/**
 * Проверяет, может ли пользователь обновить настройки чата
 *
 * Только GROUP/CHANNEL-чаты могут быть переименованы/перекрыты:
 * PRIVATE-чаты имеют имя, производное от участников, FAVOURITES/SYSTEM
 * — защищены. Для приватного чата OWNER/ADMIN-роль выдаётся
 * автоматически обоим участникам, поэтому формальная проверка
 * проходит, но обновлять такие чаты нельзя.
 */
export async function canUpdateChat(
  userId: string,
  chatId: string
): Promise<boolean> {
  const chatUser = await prisma.chatUser.findUnique({
    where: { chatId_userId: { chatId, userId } },
    select: {
      role: true,
      status: true,
      chat: { select: { type: true, attributesAccess: true } },
    },
  });

  if (!chatUser) return false;

  // Только GROUP и CHANNEL можно редактировать.
  // PRIVATE / SYSTEM / FAVOURITES — нет.
  if (!['GROUP', 'CHANNEL'].includes(chatUser.chat.type)) return false;

  // GV2 (feature 2026-12-23): only ACTIVE members act; the per-group
  // attributesAccess level decides who may edit the group profile.
  if (chatUser.status !== 'ACTIVE') return false;
  switch (chatUser.chat.attributesAccess) {
    case 'OWNER_ONLY':
      return chatUser.role === 'OWNER';
    case 'ALL_MEMBERS':
      return true;
    default: // ADMIN_AND_OWNER
      return ['OWNER', 'ADMIN'].includes(chatUser.role);
  }
}

/**
 * Проверяет, может ли пользователь добавить участника
 *
 * Только GROUP/CHANNEL-чаты поддерживают добавление участников.
 * PRIVATE-чаты создаются через отдельный flow (createPrivateChat).
 */
export async function canAddParticipant(
  userId: string,
  chatId: string
): Promise<boolean> {
  const chatUser = await prisma.chatUser.findUnique({
    where: { chatId_userId: { chatId, userId } },
    select: { role: true, status: true, chat: { select: { type: true, memberAddAccess: true } } },
  });

  if (!chatUser) return false;
  if (!['GROUP', 'CHANNEL'].includes(chatUser.chat.type)) return false;
  // GV2 (feature 2026-12-23): per-group memberAddAccess decides.
  if (chatUser.status !== 'ACTIVE') return false;
  switch (chatUser.chat.memberAddAccess) {
    case 'OWNER_ONLY':
      return chatUser.role === 'OWNER';
    case 'ALL_MEMBERS':
      return true;
    default: // ADMIN_AND_OWNER
      return ['OWNER', 'ADMIN'].includes(chatUser.role);
  }
}

/**
 * Проверяет, может ли пользователь исключить участника
 *
 * Защита владельца: OWNER не может быть исключён НИКЕМ — ни админом,
 * ни другим овнером. Чтобы убрать владельца из группы, он должен сначала
 * передать ownership через `participant.role_update` (сделать кого-то
 * другого OWNER, что автоматически понизит его самого до ADMIN),
 * либо удалить группу целиком через `chat.delete`.
 */
export async function canRemoveParticipant(
  userId: string,
  chatId: string,
  targetUserId: string
): Promise<boolean> {
  // Нельзя исключить самого себя через removeParticipant (используйте leaveChat)
  if (userId === targetUserId) return false;

  const role = await getUserRoleInChat(chatId, userId);
  if (role === null || !['OWNER', 'ADMIN', 'MODERATOR'].includes(role)) return false;

  // Целевой пользователь должен быть участником.
  const targetRole = await getUserRoleInChat(chatId, targetUserId);
  if (targetRole === null) return false;

  // Защита владельца: никто не может исключить OWNER.
  // Владелец должен сначала передать ownership или удалить чат.
  if (targetRole === 'OWNER') return false;

  // Владелец может исключать любого (кроме OWNER — см. выше).
  if (role === 'OWNER') return true;

  // Админ и модератор могут исключать только MEMBER (не другого
  // админа/модератора) — единая лестница с удалением чужих сообщений
  // (canDeleteMessage). Итерация #56: MODERATOR получил право кика.
  return targetRole === 'MEMBER';
}

/**
 * Проверяет, может ли пользователь изменить роль участника
 *
 * Защита владельца: OWNER не может быть понижен напрямую —
 * только через механизм передачи ownership. Если овнер хочет уйти
 * или понизить себя, он должен сначала повысить другого участника
 * до OWNER: тогда текущий овнер автоматически станет ADMIN.
 *
 * Это реализовано в `updateParticipantRole` (command-handlers.ts):
 * если targetUserId — текущий OWNER и newRole !== 'OWNER', операция
 * отклоняется. Если newRole === 'OWNER' и issuer — текущий OWNER,
 * происходит атомарная передача ownership (старый овнер → ADMIN).
 */
export async function canUpdateParticipantRole(
  userId: string,
  chatId: string,
  targetUserId: string
): Promise<boolean> {
  // Только владелец может изменять роли
  const role = await getUserRoleInChat(chatId, userId);
  if (role === null || role !== 'OWNER') return false;

  // Нельзя изменить свою роль напрямую — используй передачу ownership
  // (выбери другого участника и повысь его до OWNER).
  if (userId === targetUserId) return false;

  return true;
}

/**
 * Проверяет, может ли пользователь очистить чат
 */
export async function canClearChat(
  userId: string,
  chatId: string,
  clearFor: 'me' | 'everyone'
): Promise<boolean> {
  if (!await isChatParticipant(chatId, userId)) return false;
  
  if (clearFor === 'me') return true;
  
  const role = await getUserRoleInChat(chatId, userId);
  return role !== null && ['OWNER', 'ADMIN'].includes(role);
}

// canExportChat / canReportMessage removed together with their commands
// (directive 2026-09-24, #62): chat export is built on the client from its
// decrypted IndexedDB copy; message reports have no moderation inbox.

/**
 * Проверяет, может ли пользователь реагировать на сообщения
 *
 * C3 (spoofing fix): If the payload contains a `userId` field (the
 * reaction is being attributed to a specific user), it MUST match the
 * authenticated issuer. Without this check, any chat participant
 * could add/remove reactions on behalf of another participant.
 */
export async function canReactMessage(
  userId: string,
  chatId: string,
  payloadUserId?: string,
): Promise<boolean> {
  // If the payload declared a userId, it must equal the issuer.
  if (payloadUserId && payloadUserId !== userId) return false;
  // Любой участник чата может ставить реакции
  return await isChatParticipant(chatId, userId);
}

/**
 * Проверяет, может ли пользователь закрепить сообщение
 */
export async function canPinMessage(
  userId: string,
  chatId: string
): Promise<boolean> {
  // Любой участник чата может закреплять сообщения
  return await isChatParticipant(chatId, userId);
}

/**
 * Проверяет, может ли пользователь открепить сообщение
 */
export async function canUnpinMessage(
  userId: string,
  chatId: string
): Promise<boolean> {
  // Любой участник чата может откреплять сообщения
  return await isChatParticipant(chatId, userId);
}

/**
 * Проверяет, может ли пользователь снять свою реакцию с сообщения
 */
export async function canUnreactMessage(
  userId: string,
  chatId: string,
  targetUserId: string
): Promise<boolean> {
  // Пользователь может снять только СВОЮ реакцию
  if (userId !== targetUserId) return false;
  
  // И должен быть участником чата
  return await isChatParticipant(chatId, userId);
}


// ==================== GV2 private groups (feature 2026-12-23) ====================

/**
 * Ban permission ladder (mirrors canRemoveParticipant):
 * OWNER bans anyone except the OWNER; ADMIN/MODERATOR ban only MEMBERs.
 * Non-members and PENDING members cannot ban.
 */
export async function canBanParticipant(
  userId: string,
  chatId: string,
  targetUserId: string
): Promise<boolean> {
  if (userId === targetUserId) return false;
  const role = await getUserRoleInChat(chatId, userId);
  if (role === null || !['OWNER', 'ADMIN', 'MODERATOR'].includes(role)) return false;
  // PENDING members hold a role but are not active participants.
  const self = await prisma.chatUser.findUnique({
    where: { chatId_userId: { chatId, userId } },
    select: { status: true },
  });
  if (!self || self.status !== 'ACTIVE') return false;
  const targetRole = await getUserRoleInChat(chatId, targetUserId);
  if (targetRole === 'OWNER') return false; // ownership protection
  if (['ADMIN', 'MODERATOR'].includes(role) && targetRole !== null && targetRole !== 'MEMBER') {
    return false; // admins/moderators ban only plain members
  }
  return true;
}

/** Unban: OWNER or ADMIN of the group (active members only). */
export async function canUnbanParticipant(
  userId: string,
  chatId: string
): Promise<boolean> {
  const chatUser = await prisma.chatUser.findUnique({
    where: { chatId_userId: { chatId, userId } },
    select: { role: true, status: true, chat: { select: { type: true } } },
  });
  if (!chatUser) return false;
  if (!['GROUP', 'CHANNEL'].includes(chatUser.chat.type)) return false;
  if (chatUser.status !== 'ACTIVE') return false;
  return ['OWNER', 'ADMIN'].includes(chatUser.role);
}
