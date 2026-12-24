/**
 * Scroll-driving event effects for the chat message list: chat-change
 * reset (bottom stick), initial scroll to first unread, the
 * chat-selected event, new-message bottom-follow (own vs incoming),
 * the message-sent echo and the scroll-to-quoted-message event with
 * highlight. Extracted from ChatMessages.tsx (RULES.md §1.11); logic
 * preserved verbatim.
 */

import { useEffect, useRef } from 'react';

import type { Message } from '@/types';

import { normalizeMessageId } from './chat-message-utils';

export interface UseChatScrollEventsParams {
  chatId: string | undefined;
  isLoading: boolean;
  listItemsLength: number;
  findFirstUnreadMessage: () => string | null;
  scrollToMessage: (messageId: string, smooth?: boolean) => Promise<void>;
  stickToBottom: (durationMs?: number) => void;
  scrollToBottom: (smooth?: boolean) => void;
  checkIsAtBottom: () => boolean;
  isAtBottomRef: React.RefObject<boolean>;
  isPaginatingRef: React.RefObject<boolean>;
  scrollRef: React.RefObject<HTMLDivElement | null>;
  scrollTimeoutRef: React.RefObject<ReturnType<typeof setTimeout> | null>;
  savedScrollHeightRef: React.RefObject<number>;
  allMessages: Message[] | undefined;
  paginationCutoffTime: number;
  currentUserId: string | undefined;
  quotedMessagesCache: Map<string, Message>;
  loadQuotedMessage: (replyToId: string, currentChatId: string) => Promise<void>;
  highlightMessage: (messageId: string) => void;
  highlightTimeoutRef: React.RefObject<ReturnType<typeof setTimeout> | null>;
}

export function useChatScrollEvents({
  chatId,
  isLoading,
  listItemsLength,
  findFirstUnreadMessage,
  scrollToMessage,
  stickToBottom,
  scrollToBottom,
  checkIsAtBottom,
  isAtBottomRef,
  isPaginatingRef,
  scrollRef,
  scrollTimeoutRef,
  savedScrollHeightRef,
  allMessages,
  paginationCutoffTime,
  currentUserId,
  quotedMessagesCache,
  loadQuotedMessage,
  highlightMessage,
  highlightTimeoutRef,
}: UseChatScrollEventsParams) {
  const hasScrolledToUnreadRef = useRef(false);
  const messageIdsRef = useRef<Set<string>>(new Set());

  // NOTE: do NOT disconnect the IntersectionObserver here — that was
  // BUG #1 which killed pagination after initial load. The observer
  // effect at line 461 manages its own lifecycle.

  useEffect(() => {
    isAtBottomRef.current = true;
    isPaginatingRef.current = false;
    hasScrolledToUnreadRef.current = false;
    messageIdsRef.current = new Set();
    savedScrollHeightRef.current = 0;

    if (scrollTimeoutRef.current) clearTimeout(scrollTimeoutRef.current);

    if (scrollRef.current && !isLoading) {
      setTimeout(() => stickToBottom(), 50);
    }
  }, [
    chatId,
    isLoading,
    stickToBottom,
    isAtBottomRef,
    isPaginatingRef,
    savedScrollHeightRef,
    scrollRef,
    scrollTimeoutRef,
  ]);

  // ===== Scroll to unread =====

  useEffect(() => {
    if (isLoading || listItemsLength === 0 || hasScrolledToUnreadRef.current) return;
    const id = findFirstUnreadMessage();
    if (id) setTimeout(() => { void scrollToMessage(id, false); hasScrolledToUnreadRef.current = true; }, 100);
    else hasScrolledToUnreadRef.current = true;
  }, [isLoading, listItemsLength, findFirstUnreadMessage, scrollToMessage]);

  // ===== Chat selected event =====

  useEffect(() => {
    const handler = (evt: CustomEvent<{ chatId: string }>) => {
      if (evt.detail.chatId !== chatId) return;
      hasScrolledToUnreadRef.current = false;
      // Try to scroll to the first unread message first; fall back to
      // scrolling to the bottom if there are no unread messages.
      const unreadId = findFirstUnreadMessage();
      if (unreadId) {
        setTimeout(() => { void scrollToMessage(unreadId, false); hasScrolledToUnreadRef.current = true; }, 100);
      } else {
        setTimeout(() => stickToBottom(), 100);
      }
    };
    window.addEventListener('zerochat:chat-selected', handler as EventListener);
    return () => window.removeEventListener('zerochat:chat-selected', handler as EventListener);
  }, [chatId, stickToBottom, findFirstUnreadMessage, scrollToMessage, isAtBottomRef, isPaginatingRef]);

  // ===== New messages =====

  useEffect(() => {
    if (!allMessages) return;
    if (isPaginatingRef.current) {
      messageIdsRef.current = new Set(allMessages.map(m => m.id));
      return;
    }

    const currentIds = new Set(allMessages.map(m => m.id));
    const newMsgs = allMessages.filter(m => !messageIdsRef.current.has(m.id));

    if (newMsgs.length > 0) {
      const isPagination = newMsgs.some(m => new Date(m.createdAt).getTime() < paginationCutoffTime);

      if (!isPagination) {
        const hasOwn = newMsgs.some(m => m.senderId === currentUserId);

        if (hasOwn) {
          scrollToBottom(!checkIsAtBottom());
        } else if (isAtBottomRef.current) {
          scrollToBottom(false);
        }
      }
    }

    messageIdsRef.current = currentIds;
  }, [allMessages, paginationCutoffTime, currentUserId, checkIsAtBottom, scrollToBottom, isAtBottomRef, isPaginatingRef]);

   // ===== Message sent event =====

   useEffect(() => {
     const handler = () => scrollToBottom(!checkIsAtBottom());
     window.addEventListener('zerochat:message-sent', handler);
     return () => window.removeEventListener('zerochat:message-sent', handler);
   }, [checkIsAtBottom, scrollToBottom, highlightTimeoutRef]);

   // ===== Scroll to quoted message event =====

  // Shared highlight flash: apply the bg-primary/10 highlight to a message
  // for 3 seconds (Telegram-style). Used by both the quote-click event and
  // the pinned-banner click.
   useEffect(() => {
     const handler = (evt: CustomEvent<{ messageId: string; chatId: string }>) => {
       if (evt.detail.chatId !== chatId) return;

       const targetMessageId = normalizeMessageId(evt.detail.messageId);

       // Clear previous highlight
       if (highlightTimeoutRef.current) {
         clearTimeout(highlightTimeoutRef.current);
       }

       // Function to scroll and highlight
       const scrollAndHighlight = async () => {
         // Check if message is in current list
         const message = allMessages?.find(m => normalizeMessageId(m.id) === targetMessageId);

         if (message) {
           // Message is loaded, scroll to it. Telegram Web jumps instantly
           // to the quoted message (no smooth animation for far targets)
           // and flashes the highlight — match that UX.
           void scrollToMessage(message.id, false);
           highlightMessage(targetMessageId);
         } else {
           // Message not in current page, try to load from IndexedDB
           await loadQuotedMessage(evt.detail.messageId, chatId);

           // After loading, scroll to it (it should be in cache now)
           // Wait a bit for state update
           setTimeout(() => {
             const cachedMessage = quotedMessagesCache.get(targetMessageId);
             if (cachedMessage) {
               void scrollToMessage(cachedMessage.id, false);
               highlightMessage(targetMessageId);
             } else {
               console.warn('[ChatMessages] Could not load quoted message for highlighting:', targetMessageId);
             }
           }, 100);
         }
       };

       void scrollAndHighlight();
     };

     window.addEventListener('zerochat:scroll-to-message', handler as EventListener);
     return () => window.removeEventListener('zerochat:scroll-to-message', handler as EventListener);
   }, [chatId, allMessages, quotedMessagesCache, scrollToMessage, loadQuotedMessage, highlightMessage, highlightTimeoutRef]);
}
