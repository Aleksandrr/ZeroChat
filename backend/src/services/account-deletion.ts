/**
 * Account deletion (аудит приватности P0-1, итерация #56).
 *
 * Право на удаление: GDPR Art. 17 (right to erasure), 152-ФЗ ст. 9.
 * Подтверждение паролем выполняется на уровне роута (users.ts);
 * этот сервис — транзакционный каскад.
 *
 * Стратегия каскада:
 * - ГРУППЫ во владении: трансфер OWNER ближайшему ADMIN (иначе старейшему
 *   участнику) — группа живёт для остальных; группа без других участников
 *   удаляется. `Chat.createdById` — required (Restrict), поэтому трансфер
 *   обязателен ДО удаления пользователя.
 * - Приватные 1:1 чаты (чьи бы ни был создатель), а также FAVORITES и
 *   SYSTEM чаты пользователя: удаляются целиком — серверные метаданные
 *   графа исчезают с обеих сторон. Локальные копии сообщений остаются на
 *   устройствах (транзитная модель сервера) — это не данные сервера.
 * - Pending-сообщения автора (offline-очередь) + их File-строки: удаляются
 *   (`Message.authorId` — required, Restrict).
 * - Медиа-блобы пользователя: строки уходят каскадом (MediaObject.ownerId
 *   Cascade), файлы снимаются с диска ПОСЛЕ транзакции (best-effort).
 * - Всё остальное — Prisma onDelete: Cascade: devices (+ Signal-ключи
 *   через DeviceKeys.userId Cascade), refresh_tokens, backup_codes,
 *   sync_events, pending_commands, user_folders, chat_users, mutes,
 *   read-statuses, join-requests; ChatJoinRequest.reviewedBy — SetNull.
 *
 * Системный бот защищён от удаления (403).
 */

import { rm } from 'fs/promises';

import { prisma } from '../prisma/client.js';
import { mediaFilePath } from './media.js';

/** ID системного бота (ZeroChat) — вычищается из поиска и не удаляем. */
export const SYSTEM_BOT_USER_ID = '00000000-0000-0000-0000-000000000001';

export class AccountDeletionError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly statusCode: number,
  ) {
    super(message);
    this.name = 'AccountDeletionError';
  }
}

/**
 * Удалить аккаунт со всеми серверными данными. Идемпотентен по факту
 * (повторный вызов для несуществующего пользователя — 404).
 */
export async function deleteAccount(userId: string): Promise<void> {
  if (userId === SYSTEM_BOT_USER_ID) {
    throw new AccountDeletionError(
      'System account cannot be deleted',
      'SYSTEM_ACCOUNT_PROTECTED',
      403,
    );
  }

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true },
  });
  if (!user) {
    throw new AccountDeletionError('User not found', 'USER_NOT_FOUND', 404);
  }

  // --- 1. Медиа-блобы пользователя: ключи для послетранзакционного unlink
  const ownedMedia = await prisma.mediaObject.findMany({
    where: { ownerId: userId },
    select: { storageKey: true },
  });

  // --- 1b. Устройства пользователя: для зачистки строк без FK
  // (MediaDelivery.deviceId — плоская строка, не связь).
  const ownedDeviceIds = await prisma.device.findMany({
    where: { userId },
    select: { deviceId: true },
  });

  // --- 2. Классификация чатов
  // Все чаты, где пользователь — участник (его ChatUser-строки уйдут
  // каскадом; для приватных решаем судьбу чата целиком).
  const memberChats = await prisma.chat.findMany({
    where: { chatUsers: { some: { userId } } },
    select: {
      id: true,
      isGroup: true,
      createdById: true,
      chatUsers: {
        select: { userId: true, role: true, joinedAt: true },
      },
    },
  });

  const groupChatsToTransfer: string[] = [];
  const chatsToDelete: string[] = [];
  for (const chat of memberChats) {
    const others = chat.chatUsers.filter((cu) => cu.userId !== userId);
    if (!chat.isGroup) {
      // Приватный/FAVORITES/SYSTEM: удаляем целиком (вторая сторона
      // сохраняет локальные копии — транзитная модель).
      chatsToDelete.push(chat.id);
    } else if (others.length === 0) {
      // Группа без других участников — удаляется.
      chatsToDelete.push(chat.id);
    } else if (chat.createdById === userId) {
      // Группа в ВЛАДЕНИИ удаляемого: владение уходит живому участнику.
      groupChatsToTransfer.push(chat.id);
    }
    // Группа, где удаляемый — просто участник: ничего не делаем, его
    // ChatUser-строка уйдёт каскадом, группа и её владелец не тронуты.
  }

  // --- 3. Транзакция
  await prisma.$transaction(async (tx) => {
    // 3a. Трансфер владения группами (до user.delete — Chat.createdById
    // Restrict). Новым владельцем — старейший ADMIN, иначе старейший
    // участник.
    for (const chatId of groupChatsToTransfer) {
      const members = await tx.chatUser.findMany({
        where: { chatId, userId: { not: userId } },
        // Стабильный порядок: старейший по joinedAt, при равенстве
        // (массовое добавление — одинаковые миллисекунды) — по userId,
        // иначе выбор наследника недетерминирован.
        orderBy: [{ joinedAt: 'asc' }, { userId: 'asc' }],
        select: { id: true, userId: true, role: true, joinedAt: true },
      });
      const heir =
        members.find((m) => m.role === 'ADMIN') ?? members[0];
      if (!heir) {
        // Выпарили между чтением и транзакцией (гонка с leave) — удаляем.
        await tx.chat.deleteMany({ where: { id: chatId } });
        continue;
      }
      await tx.chat.update({
        where: { id: chatId },
        data: { createdById: heir.userId },
      });
      await tx.chatUser.update({
        where: { id: heir.id },
        data: { role: 'OWNER' },
      });
    }

    // 3b. Удаление приватных/персональных/пустых чатов (каскад уносит их
    // сообщения, pending-очереди, медиа-связи, папки и мьюты).
    await tx.chat.deleteMany({ where: { id: { in: chatsToDelete } } });

    // 3c. Pending-сообщения автора в чужих группах (Message.authorId —
    // Restrict), сначала их File-строки (опциональная связь).
    await tx.file.deleteMany({
      where: { message: { authorId: userId } },
    });
    await tx.message.deleteMany({ where: { authorId: userId } });

    // 3c'. Строки-хвосты без FK к пользователю (полные строки):
    // - SKDM: адресованные пользователю и им отправленные;
    // - MediaDelivery: получения его устройствами (иначе останется
    //   след «устройство Х забирало медиа Y»).
    await tx.senderKeyDistributionMessage.deleteMany({
      where: {
        OR: [{ senderUserId: userId }, { receiverUserId: userId }],
      },
    });
    if (ownedDeviceIds.length > 0) {
      await tx.mediaDelivery.deleteMany({
        where: {
          OR: [
            { userId },
            { deviceId: { in: ownedDeviceIds.map((d) => d.deviceId) } },
          ],
        },
      });
    }

    // 3d. Пользователь: devices, Signal-ключи, refresh-токены, бэкап-коды,
    // sync-события, pending-команды, папки, chat_users, mutes,
    // read-statuses, join-requests — Cascade; reviewedBy — SetNull.
    await tx.user.delete({ where: { id: userId } });
  });

  // --- 4. Блобы с диска (строки уже каскаднуты; файлы — best-effort)
  await Promise.all(
    ownedMedia.map((row) => rm(mediaFilePath(row.storageKey), { force: true })),
  );
}
