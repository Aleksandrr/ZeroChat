/**
 * Shared helpers for the message bubble: forwarded-message metadata,
 * quick-reaction set, animation window, status normalization and the
 * moderation-right computation (iteration #56).
 * Extracted from MessageBubble.tsx (RULES.md §1.11).
 */

import type { Message, User, UserRole } from '@/types';

import { QUICK_REACTIONS } from './ReactionPicker';


export interface ForwardedFromMeta {
  senderId?: string;
  senderName?: string;
  chatId?: string;
  messageId?: string;
  content?: string;
}

export function forwardedFrom(message: Message): ForwardedFromMeta | undefined {
  return (message.metadata as Record<string, unknown> | undefined)?.forwardedFrom as
    | ForwardedFromMeta
    | undefined;
}

/**
 * Право модерационного удаления ЧУЖОГО сообщения в GROUP/CHANNEL
 * (итерация #56). Плоская модель зеркалит серверную canDeleteMessage:
 * MODERATOR/ADMIN/OWNER удаляют любые чужие, КРОМЕ сообщений OWNER
 * (неприкосновенен). Роли приходят в Chat.participants (только групповые
 * чаты; в приватных их нет — обе роли undefined → false).
 */
export function canModerateDelete(
  participants: User[] | undefined,
  viewerId: string | undefined,
  senderId: string,
): boolean {
  const myRole = participants?.find(p => p.id === viewerId)?.role;
  if (myRole !== 'OWNER' && myRole !== 'ADMIN' && myRole !== 'MODERATOR') return false;
  if (myRole === 'OWNER') return true;
  const senderRole: UserRole | undefined = participants?.find(p => p.id === senderId)?.role;
  return senderRole !== 'OWNER';
}



// Берем первые 4 реакции для быстрого доступа в контекстном меню
export const QUICK_REACTIONS_FOR_MENU = QUICK_REACTIONS.slice(0, 4);


export const ANIMATION_WINDOW_MS = 5000;

// U7: MessageStatus union mixes uppercase ('SENT' | 'DELIVERED' | 'READ' |
// 'SENDING' | 'FAILED') and lowercase ('sending' | 'sent' | 'failed') variants
// because different layers (storage vs. server payload) used different
// conventions. Normalize to lowercase before branching on a specific value —
// storage layer writes lowercase, server emits uppercase, both should render
// the same check mark.
export function normalizeMessageStatus(
  status: string | undefined,
): 'sending' | 'sent' | 'delivered' | 'read' | 'failed' | 'scheduled' | null {
  if (!status) return null;
  const lower = String(status).toLowerCase();
  if (lower === 'sending' || lower === 'sent' || lower === 'delivered' || lower === 'read' || lower === 'failed' || lower === 'scheduled') {
    return lower;
  }
  return null;
}

