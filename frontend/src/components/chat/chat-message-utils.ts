/**
 * Pure helpers for the chat message list: DOM lookup of a (possibly
 * normalized) message id, the id normalizer itself (prefix/device
 * suffix stripping) and the ChatMessageItem union type.
 * Extracted from ChatMessages.tsx (RULES.md §1.11).
 */

import type { Message, User } from '@/types';

export function findMessageElement(container: HTMLElement, id: string): HTMLElement | null {
  const direct = container.querySelector(`[data-message-id="${id}"]`) as HTMLElement | null;
  if (direct) return direct;
  // `id` may be normalized ("msg-" prefix / numeric suffix stripped) while
  // the DOM attribute holds the raw id — fall back to a scan over the
  // rendered (virtualized) elements. Only ~20-30 elements are mounted.
  const els = container.querySelectorAll('[data-message-id]');
  const norm = normalizeMessageId(id);
  for (const el of els) {
    if (normalizeMessageId(el.getAttribute('data-message-id')) === norm) return el as HTMLElement;
  }
  return null;
}

export function normalizeMessageId(id: string | undefined | null | object): string {
  if (!id) {
    return '';
  }
  // Handle object case: extract id property if present
  if (typeof id === 'object' && id !== null) {
    const obj = id as { id?: string };
    if (obj.id && typeof obj.id === 'string') {
      id = obj.id;
    } else {
      // Can't extract a valid ID from object
      return '';
    }
  }
  // At this point, id should be a string (or we already returned)
  if (typeof id !== 'string') {
    return '';
  }
  // First, strip common prefixes like "msg-"
  let normalized = id;
  if (normalized.startsWith('msg-')) {
    normalized = normalized.substring(4);
  }
  // Check if the ID ends with a numeric device suffix (e.g., "-123", "-0", "-1")
  const match = normalized.match(/^(.+)-(\d+)$/);
  if (match && match[1]) {
    return match[1]; // Return the part before the numeric suffix
  }
  // Also check for sender-device pattern (e.g., "-sender-123")
  const match2 = normalized.match(/^(.+)-sender-\d+$/);
  if (match2 && match2[1]) {
    return match2[1];
  }
  // Check for pending pattern (e.g., "-pending-123")
  const match3 = normalized.match(/^(.+)-pending-\d+$/);
  if (match3 && match3[1]) {
    return match3[1];
  }
  return normalized; // Return normalized ID
}


export interface ChatMessageItem {
  type: 'message' | 'separator';
  id: string;
  message?: Message | undefined;
  date?: string | undefined;
  showAvatar?: boolean | undefined;
  showName?: boolean | undefined;
  sender?: User | undefined; // Full user object with displayName
  alignWithAvatar?: boolean | undefined;
}
