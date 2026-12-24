import { useQueryClient } from '@tanstack/react-query';
import { useVirtualizer } from '@tanstack/react-virtual';
import { Pin, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { useAuth, useChat } from '@/contexts';
import { useImageGallery } from '@/contexts/ImageGalleryContext';
import { t } from '@/i18n';
import { batchResolveDisplayNames, type ResolveNameOptions } from '@/lib/contacts/contacts-utils';
import { getPinnedMessageIds } from '@/lib/messages/db';
import { queryKeys,useMessages } from '@/queries';
import { reconcileScheduledMessages } from '@/services/scheduled-messages';
import type { Attachment, Chat, Message } from '@/types';

import { type ChatMessageItem, normalizeMessageId } from './chat-message-utils';
import { useChatListItems } from './use-chat-list-items';
import { useChatPagination } from './use-chat-pagination';
import { useChatScroll } from './use-chat-scroll';
import { useChatScrollEvents } from './use-chat-scroll-events';
import { useQuotedMessages } from './use-quoted-messages';
import { useRenderItem } from './use-render-item';

// Normalize message ID by stripping device suffixes and prefixes
// UUID format: 8-4-4-4-12 (e.g., "18dc3884-3d26-448f-a9b7-49ea491bb8d0")
// We strip:
//  - Numeric device suffixes (e.g., "-123", "-0", "-1")
//  - Sender-device pattern (e.g., "-sender-123")
//  - Pending pattern (e.g., "-pending-123")
//  - Frontend-generated "msg-" prefix (e.g., "msg-1772985252509-f5g0h23yk" -> "1772985252509-f5g0h23yk")
interface ChatMessagesProps {
  chat: Chat | null;
}


function MessagesSkeleton() {
  return (
    <div className="flex flex-col gap-3 p-4">
      {Array.from({ length: 5 }).map((_, i) => (
        <div key={i} className={`flex gap-2 ${i % 2 === 0 ? 'justify-end' : 'justify-start'}`}>
          <div className="h-10 w-1/3 bg-muted rounded animate-pulse" />
        </div>
      ))}
    </div>
  );
}



const PAGE_SIZE = 100; // Increased to ensure all messages with replies are loaded

export function ChatMessages({ chat }: ChatMessagesProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const topObserverRef = useRef<HTMLDivElement>(null);
  const { user: currentUser } = useAuth();
  const { openContactCard, unpinMessage } = useChat();
  const queryClient = useQueryClient();
  const chatId = chat?.id;
  const chatType = chat?.type;

  // State for resolved display names (senderId -> displayName)
  const [resolvedSenderNames, setResolvedSenderNames] = useState<Map<string, string>>(new Map());


  // ===== REFS =====

    // ===== HIGHLIGHT STATE =====
    // ID сообщения, которое нужно подсветить (при клике на репли)
    const [highlightedMessageId, setHighlightedMessageId] = useState<string | null>(null);
    const highlightTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

        // Запрашиваем сообщения
    const {
      fetchNextPage,
      hasNextPage,
      isFetchingNextPage,
      isLoading,
      isError,
      paginationCutoffTime,
      allMessages,
      initialLoadDone,
      loadAround,
     } = useMessages(chatId || null, PAGE_SIZE);

    // Image gallery context
    const { openGallery } = useImageGallery();

    // ===== RESOLVE DISPLAY NAMES FOR SENDERS =====
    // Batch resolve display names for senders not in participants
    useEffect(() => {
      if (!allMessages || allMessages.length === 0) return;

      // Collect data for each missing sender: chatId and whether they have any non-forwarded message
      const missingSenderData = new Map<string, { chatId: string; hasNonForwarded: boolean }>();

      for (const msg of allMessages) {
        const senderInParticipants = chat?.participants.some(p => p.id === msg.senderId);
        if (!senderInParticipants) {
          const existing = missingSenderData.get(msg.senderId);
          const chatId = msg.chatId || chat?.id || '';
          const isNonForwarded = msg.metadata?.forwardedFrom === undefined;
          if (existing) {
            // If we already have a record, update hasNonForwarded if this message is non-forwarded
            if (isNonForwarded) {
              existing.hasNonForwarded = true;
            }
            // Keep the first chatId (they should all be the same for a given chat)
          } else {
            missingSenderData.set(msg.senderId, {
              chatId,
              hasNonForwarded: isNonForwarded,
            });
          }
        }
      }

      if (missingSenderData.size === 0) return;

      // Build requests: isForwarded = true only if ALL messages from this sender are forwarded
      const requests: ResolveNameOptions[] = Array.from(missingSenderData.entries()).map(([senderId, data]) => ({
        userId: senderId,
        chatId: data.chatId,
        isForwarded: !data.hasNonForwarded,
      }));

      batchResolveDisplayNames(requests).then(result => {
        setResolvedSenderNames(result);
      }).catch(error => {
        console.error('[ChatMessages] Failed to resolve display names:', error);
      });
    }, [allMessages, chat?.participants, chat?.id]);

    // Compute all image attachments from all messages in order (by message time)
    const allImageAttachments = useMemo(() => {
      if (!allMessages || allMessages.length === 0) return [];
      const images: Attachment[] = [];
      // Sort messages by createdAt to maintain order
      const sortedMessages = [...allMessages].sort((a, b) =>
        new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
      );
      sortedMessages.forEach(message => {
        if (message.attachments) {
          message.attachments.forEach(att => {
            if (att.type === 'image') {
              images.push(att);
            }
          });
        }
      });
      return images;
    }, [allMessages]);

    // Handler for image click - opens gallery with all images in chat
    const handleImageClick = useCallback((clickedAttachment: Attachment) => {
      // Find the global index of the clicked image in allImageAttachments
      const globalIndex = allImageAttachments.findIndex(att => att.id === clickedAttachment.id);
      if (globalIndex !== -1) {
        openGallery(allImageAttachments, globalIndex);
      }
    }, [allImageAttachments, openGallery]);


  const { quotedMessagesCache, loadQuotedMessage, clearQuotedMessages } = useQuotedMessages(chat);


  const { listItems, lastPinnedItem, pinnedCount } = useChatListItems({
    allMessages,
    chat,
    chatType,
    currentUser,
    resolvedSenderNames,
  });

  const {
    checkIsAtBottom,
    scrollToBottom,
    stickToBottom,
    stabilizeScroll,
    scrollToMessage,
    isAtBottomRef,
    scrollAnchorRef,
    listItemsRef,
    virtualizerRef,
    avgItemHeightRef,
  } = useChatScroll({ scrollRef, chatId, loadAround });

  const findFirstUnreadMessage = useCallback((): string | null => {
    if (!chat?.unreadCount || chat.unreadCount === 0) return null;
    const msgs = listItems.filter((item): item is ChatMessageItem & { type: 'message'; message: Message } =>
      item.type === 'message' && !!item.message
    );
    if (msgs.length === 0) return null;
    const unreadStartIndex = Math.max(0, msgs.length - (chat.unreadCount ?? 0));
    return msgs[unreadStartIndex]?.message?.id ?? null;
  }, [listItems, chat?.unreadCount]);

  const {
    isPaginatingRef,
    savedScrollHeightRef,
    scrollTimeoutRef,
    handleScroll,
  } = useChatPagination({
    scrollRef,
    topObserverRef,
    chatId,
    hasNextPage,
    isFetchingNextPage,
    fetchNextPage,
    allMessagesLength: allMessages.length,
    scrollAnchorRef,
    checkIsAtBottom,
    isAtBottomRef,
  });

  const highlightMessage = useCallback((messageId: string) => {
    if (highlightTimeoutRef.current) {
      clearTimeout(highlightTimeoutRef.current);
    }
    setHighlightedMessageId(messageId);
    highlightTimeoutRef.current = setTimeout(() => {
      setHighlightedMessageId(null);
    }, 3000);
  }, []);

  useChatScrollEvents({
    chatId,
    isLoading,
    listItemsLength: listItems.length,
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
    paginationCutoffTime,
    currentUserId: currentUser?.id,
    quotedMessagesCache,
    loadQuotedMessage,
    highlightMessage,
    highlightTimeoutRef,
    allMessages,
  });

  // ===== RENDER =====


  // Virtualization for long message lists.
  // MUST be called before any early returns to comply with Rules of Hooks.
  const parentRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: listItems.length,
    getScrollElement: () => parentRef.current,
    // The default wrapper calls flushSync for synchronous notifications
    // (measurements, scroll adjusts). Those can fire from inside React
    // lifecycle methods (ref attach during commit), which makes React
    // throw "flushSync was called from inside a lifecycle method", DROP
    // the update and leave the virtualizer rendering a stale range.
    // Batched re-renders are plenty fast for a chat message list.
    useFlushSync: false,
    // Adaptive height estimate. A fixed 80px estimate was systematically
    // wrong for short one-line bubbles (~36px) which made every newly
    // measured item shrink the content above the viewport and visually
    // drift the messages under the user's eyes while scrolling up. The
    // rAF loop below keeps avgItemHeightRef converging toward the real
    // mean height of mounted items.
    estimateSize: () => avgItemHeightRef.current,
    overscan: 5,
    // Stable keys are CRITICAL for prepend pagination: without getItemKey
    // the measurement cache is keyed by INDEX, so every prepended page
    // shifted all cached measurements onto the wrong items, wildly
    // changing getTotalSize() several times per prepend and causing
    // visible multi-stage scroll jumps.
    getItemKey: (index: number) => listItems[index]?.id ?? index,
    // Synchronous compensation: fires whenever the virtualizer state
    // changes (measurements, range, scroll). Measurement corrections are
    // compensated in the SAME task that applied them — before paint —
    // so the user never sees the intermediate shifted frame.
    onChange: (inst) => stabilizeScroll(inst),
  });

  // (rAF anchor stabilizer + user-scroll-cancel live in useChatScroll)

  // ===== SURFACE PINNED MESSAGES OUTSIDE THE LOADED PAGE =====
  // The pinned banner reads from the loaded listItems — but a pinned
  // message may live far up in the history, outside the latest page.
  // Telegram-style behaviour requires the banner to be visible regardless
  // of which page is loaded, so after the initial load we check the chat's
  // pinned ids in IndexedDB and silently merge a window around any pinned
  // message that is not yet in the loaded set (reuse of the F5 `loadAround`
  // machinery — no toasts, no spinners).
  useEffect(() => {
    if (!chatId || !initialLoadDone) return;
    let cancelled = false;
    void (async () => {
      try {
        const pinnedIds = await getPinnedMessageIds(chatId);
        if (cancelled || pinnedIds.length === 0) return;
        for (const pid of pinnedIds.slice(0, 5)) {
          if (cancelled) return;
          const already = listItemsRef.current.some(
            it => it.message && normalizeMessageId(it.message.id) === normalizeMessageId(pid)
          );
          if (!already) {
            await loadAround(pid);
          }
        }
      } catch (err) {
        console.warn('[ChatMessages] Pinned-message surfacing failed:', err);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [chatId, initialLoadDone, loadAround, listItemsRef]);

  // Sync the late-declared values into the refs that the early-declared
  // `scrollToMessage` callback reads through. `virtualizer` is stable
  // across renders (per @tanstack/react-virtual's contract), but we
  // still update the ref in `useEffect` to be defensive against future
  // changes.
  useEffect(() => {
    listItemsRef.current = listItems;
  }, [listItems, listItemsRef]);

  useEffect(() => {
    virtualizerRef.current = virtualizer;
  }, [virtualizer, virtualizerRef]);

  const renderItem = useRenderItem({
    currentUser,
    allMessages,
    quotedMessagesCache,
    highlightedMessageId,
    chat,
    handleImageClick,
    openContactCard,
  });

  // Effect to load missing quoted messages when listItems change
  useEffect(() => {
    if (!chatId) return;
    
    // Collect all replyTo IDs from visible messages
    const replyToIds = new Set<string>();
    listItems.forEach(item => {
      if (item.type === 'message' && item.message?.replyTo) {
        replyToIds.add(item.message.replyTo);
      }
    });
    
    // Load each missing quoted message
    replyToIds.forEach(replyToId => {
      const normalizedId = normalizeMessageId(String(replyToId));
      
      // Check if already in allMessages or cache
      const inAllMessages = allMessages.some(m => normalizeMessageId(m.id) === normalizedId);
      if (inAllMessages || quotedMessagesCache.has(normalizedId)) {
        return;
      }
      
      // Load asynchronously
      void loadQuotedMessage(replyToId, chatId);
    });
  }, [listItems, allMessages, quotedMessagesCache, chatId, loadQuotedMessage]);

   // Clear quoted messages cache when chat changes to avoid showing messages from other chats
   useEffect(() => {
     clearQuotedMessages();
   }, [chatId, clearQuotedMessages]);

  // Scheduled (delayed) messages: reconcile local 'scheduled' copies with
  // the server's pending queue when the chat opens — flips delivered ones
  // to 'sent' and removes ones cancelled from another device.
  useEffect(() => {
    if (!chatId) return;
    let cancelled = false;
    void reconcileScheduledMessages(chatId).then((changed) => {
      if (!cancelled && changed > 0) {
        void queryClient.invalidateQueries({ queryKey: queryKeys.messages.chat(chatId) });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [chatId, queryClient]);

   
   if (isLoading && !initialLoadDone && listItems.length === 0) return <MessagesSkeleton />;
   if (isError) return <div className="flex-1 flex items-center justify-center text-muted-foreground"><p>{t('messages.loadError')}</p></div>;
   if (listItems.length === 0) return <div className="flex-1 flex items-center justify-center text-muted-foreground">{!initialLoadDone ? <MessagesSkeleton /> : <p>{t('chatList.noMessages')}</p>}</div>;
   if (!chat) return <div className="flex-1 flex items-center justify-center text-muted-foreground"><p>{t('messages.selectChat')}</p></div>;

  return (
    <div className="flex flex-col flex-1 min-h-0">
      {/* Pinned message banner (Telegram-style): the pinned message stays
          in the chronological flow below; the banner surfaces the LATEST
          pinned message, scrolls to it on click and offers quick unpin. */}
      {lastPinnedItem?.message && (
        <div className="flex items-center gap-1 px-3 py-1.5 border-b bg-muted/40 transition-colors">
          {/* Кнопка-переход к закреплённому сообщению. Действие «открепить» —
              отдельная кнопка-сиблинг: без вложенных интерактивных элементов
              и без role="button" на div (§6.3, план 005 фаза C1) */}
          <button
            type="button"
            className="flex flex-1 min-w-0 items-center gap-2 rounded-md px-1 py-0.5 text-left hover:bg-muted/70 transition-colors focus-visible:outline-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px]"
            aria-label={t('access.jumpToPinned')}
            onClick={() => {
              // Telegram-style: instant jump (no smooth animation over long
              // distances — the virtualizer cannot smooth-scroll reliably
              // through unmeasured ranges).
              void scrollToMessage(lastPinnedItem.message!.id, false);
              highlightMessage(normalizeMessageId(lastPinnedItem.message!.id));
            }}
          >
            <Pin className="w-3.5 h-3.5 shrink-0 text-primary" />
            <span className="flex-1 min-w-0">
              <span className="text-xs font-medium truncate block">
                {lastPinnedItem.sender?.displayName || lastPinnedItem.sender?.username || lastPinnedItem.message.senderUsername || t('media.messageFallback')}
              </span>
              <span className="text-xs text-muted-foreground truncate block">
                {lastPinnedItem.message.content
                  ? lastPinnedItem.message.content.slice(0, 120)
                  : lastPinnedItem.message.attachments?.length
                    ? t('media.attachment')
                    : t('media.messageFallback')}
              </span>
            </span>
            {pinnedCount > 1 && (
              <span className="text-xs text-muted-foreground shrink-0 tabular-nums">{pinnedCount}</span>
            )}
          </button>
          <button
            type="button"
            aria-label={t('access.unpin')}
            className="p-1 rounded-md hover:bg-muted shrink-0 text-muted-foreground hover:text-foreground transition-colors focus-visible:outline-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px]"
            onClick={(e) => {
              e.stopPropagation();
              void unpinMessage(lastPinnedItem.message!.id, lastPinnedItem.message!.chatId).catch((err) => {
                console.error('[ChatMessages] Banner unpin failed:', err);
              });
            }}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Scrollable message area */}
      <div
        ref={(el) => {
          scrollRef.current = el;
          parentRef.current = el;
        }}
        onScroll={handleScroll}
        className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden"
        style={{ overflowAnchor: 'none' }}
      >
        <div ref={topObserverRef} className="h-px w-full" />
        {!hasNextPage && listItems.length > 0 && <p className="text-center py-4 text-sm text-muted-foreground">{t('messages.startOfHistory')}</p>}

        {/* All messages (chronological, pinned included) - virtualized */}
        <div
          className="flex flex-col"
          style={{
            height: `${virtualizer.getTotalSize()}px`,
            width: '100%',
            position: 'relative',
          }}
        >
          {virtualizer.getVirtualItems().map((virtualItem) => {
            const item = listItems[virtualItem.index];
            if (!item) return null;

            return (
              <div
                key={item.id}
                data-index={virtualItem.index}
                ref={virtualizer.measureElement}
                style={{
                  position: 'absolute',
                  top: 0,
                  left: 0,
                  width: '100%',
                  transform: `translateY(${virtualItem.start}px)`,
                }}
              >
                {renderItem(item)}
              </div>
            );
          })}
        </div>
        <div className="h-4" />
      </div>
    </div>
  );
}
