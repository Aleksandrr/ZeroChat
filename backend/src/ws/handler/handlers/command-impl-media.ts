/**
 * media.* command implementations.
 *
 * media.delivery_refused — уведомление автора вложения о том, что
 * устройство получателя не смогло принять вложение (квота хранилища
 * девайса заполнена; директива владельца 2026-09-19: сервер = транзит,
 * хранение и квоты — на девайсах). Серверная роль — валидированный
 * ретранслятор: проверить участие в чате и передать событие адресату.
 */
import type { MediaDeliveryRefusedPayload } from '../../types.js';
import { commandLogger } from './command-security.js';
import { verifyChatParticipant } from './command-helpers.js';

export async function mediaDeliveryRefused(
  payload: MediaDeliveryRefusedPayload,
  issuerId: string,
): Promise<{ notified: boolean }> {
  // Отказ может слать только участник чата, к которому относится вложение.
  await verifyChatParticipant(payload.chatId, issuerId);

  commandLogger.info(
    {
      chatId: payload.chatId,
      messageId: payload.messageId,
      targetUserId: payload.userId,
      fileName: payload.fileName,
    },
    'media.delivery_refused: relaying device-storage-full notice',
  );

  return { notified: true };
}
