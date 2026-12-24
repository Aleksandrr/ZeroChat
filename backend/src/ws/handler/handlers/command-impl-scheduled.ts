/**
 * Command implementations: message.schedule / message.schedule_cancel
 * (feature: delayed messages, owner directive 2026-09-21).
 *
 * Thin adapters over services/scheduled-messages.ts — the command bus
 * supplies the authoritative issuer identity (userId + device ids from
 * the authenticated WS session, never client-supplied values).
 */
import type {
  MessageScheduleCancelPayload,
  MessageSchedulePayload,
} from '../../types.js';
import { cancelScheduledMessage, scheduleMessage } from '../../../services/scheduled-messages.js';

export async function scheduleMessageCommand(
  payload: MessageSchedulePayload,
  issuerId: string,
  issuer: { deviceId: string; signalDeviceId: number },
): Promise<{ scheduleId: string; messageId: string; sendAt: string }> {
  if (!issuer || typeof issuer.signalDeviceId !== 'number') {
    throw new Error('Отложенное сообщение требует идентификацию устройства отправителя');
  }
  return scheduleMessage(payload, issuerId, issuer.deviceId, issuer.signalDeviceId);
}

export async function cancelScheduledMessageCommand(
  payload: MessageScheduleCancelPayload,
  issuerId: string,
): Promise<{ cancelled: boolean }> {
  return cancelScheduledMessage(payload.chatId, payload.messageId, issuerId);
}
