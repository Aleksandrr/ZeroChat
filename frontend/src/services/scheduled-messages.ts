/**
 * Scheduled (delayed) messages — client service.
 *
 * The scheduling DEVICE keeps its own local copy (status 'scheduled') in
 * IndexedDB; other devices of the author learn about the message only
 * when the server delivers it at sendAt (standard self-delivery echo).
 *
 * Reconciliation rules (chat open / app start / list refresh):
 *   - local 'scheduled' message + sendAt passed + NOT in the server
 *     pending list → the server already delivered it → flip to 'sent';
 *   - local 'scheduled' message + sendAt NOT passed + NOT in the server
 *     pending list → cancelled from another device → remove locally;
 *   - still pending on the server → keep waiting.
 */

import { t } from '@/i18n';
import { API_BASE_URL } from '@/lib/config/urls';
import type { StoredMessage } from '@/lib/messages/db';
import {
  deleteMessage,
  getChatMessages,
  updateMessageStatus,
} from '@/lib/messages/db';

import { getAccessToken } from './auth/tokens';

export interface ScheduledItem {
  messageId: string;
  kind: 'private' | 'group';
  sendAt: string;
}

export class ScheduledMessagesError extends Error {}

export async function fetchScheduledMessages(chatId: string): Promise<ScheduledItem[]> {
  const token = getAccessToken();
  const headers: Record<string, string> = {};
  if (token) headers['Authorization'] = `Bearer ${token}`;

  let response: Response;
  try {
    response = await fetch(`${API_BASE_URL}/chats/${encodeURIComponent(chatId)}/scheduled`, {
      headers,
      credentials: 'include',
    });
  } catch {
    throw new ScheduledMessagesError(t('errors.network'));
  }
  if (!response.ok) {
    throw new ScheduledMessagesError(t('scheduled.listFailed'));
  }
  const body = (await response.json()) as { success: boolean; data: ScheduledItem[] };
  return body.success ? body.data : [];
}

/** Messages from the chat store that are still in the 'scheduled' state. */
export async function getLocalScheduledMessages(chatId: string): Promise<StoredMessage[]> {
  const all = await getChatMessages(chatId);
  return all.filter((m) => m.status === 'scheduled');
}

/**
 * Bring the local 'scheduled' copies in line with the server's pending
 * queue. Returns the number of flipped/removed locals (0 = in sync).
 */
export async function reconcileScheduledMessages(chatId: string): Promise<number> {
  const [locals, pending] = await Promise.all([
    getLocalScheduledMessages(chatId),
    fetchScheduledMessages(chatId).catch(() => null), // offline → skip reconcile
  ]);
  if (pending === null) return 0;

  const pendingIds = new Set(pending.map((p) => p.messageId));
  let changed = 0;

  for (const local of locals) {
    if (pendingIds.has(local.id)) continue;

    const scheduledAt = readScheduledAt(local);
    if (scheduledAt !== null && scheduledAt <= Date.now()) {
      // Not pending + due → the server delivered it at sendAt.
      await updateMessageStatus(local.id, 'sent');
    } else {
      // Not pending + not due → cancelled from another device.
      await deleteMessage(local.id);
    }
    changed++;
  }
  return changed;
}

/** metadata.scheduledAt (epoch ms) if present and parseable. */
export function readScheduledAt(
  message: { metadata?: Record<string, unknown> | undefined } | null | undefined,
): number | null {
  const raw = message?.metadata?.['scheduledAt'];
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
}

/**
 * Local timer: flip the scheduling device's copy to 'sent' once sendAt
 * passes (the server delivery and this flip are independent — the timer
 * only updates the local badge; the message content was already sent by
 * the server pipeline).
 */
export function scheduleLocalStatusFlip(
  messageId: string,
  sendAt: number,
  onFlipped?: () => void,
): ReturnType<typeof setTimeout> {
  const delay = Math.max(0, sendAt - Date.now());
  return setTimeout(() => {
    void updateMessageStatus(messageId, 'sent')
      .then(() => onFlipped?.())
      .catch(() => undefined);
  }, delay);
}
