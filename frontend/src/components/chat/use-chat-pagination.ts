/**
 * Infinite-scroll pagination for the chat message list: top-triggered
 * page loads (IntersectionObserver + scroll-position fallback), the
 * stale-closure-safe observer rewiring on chat change and the
 * scroll-height restoration after prepend.
 * Extracted from ChatMessages.tsx (RULES.md §1.11); logic verbatim.
 */

import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';

export interface UseChatPaginationParams {
  scrollRef: React.RefObject<HTMLDivElement | null>;
  topObserverRef: React.RefObject<HTMLDivElement | null>;
  chatId: string | undefined;
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  fetchNextPage: () => Promise<unknown>;
  allMessagesLength: number;
  scrollAnchorRef: React.RefObject<{ key: number | string; start: number } | null>;
  checkIsAtBottom: () => boolean;
  isAtBottomRef: React.RefObject<boolean>;
}

export function useChatPagination({
  scrollRef,
  topObserverRef,
  chatId,
  hasNextPage,
  isFetchingNextPage,
  fetchNextPage,
  allMessagesLength,
  scrollAnchorRef,
  checkIsAtBottom,
  isAtBottomRef,
}: UseChatPaginationParams) {
  const isPaginatingRef = useRef(false);
  const savedScrollHeightRef = useRef<number>(0);
  const observerRef = useRef<IntersectionObserver | null>(null);
  const scrollTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);


   const handleLoadMore = useCallback(async () => {
     if (!hasNextPage) {
       return;
     }
     if (isFetchingNextPage) {
       return;
     }
     if (isPaginatingRef.current) {
       return;
     }

     const container = scrollRef.current;
     if (!container) {
       return;
     }

     savedScrollHeightRef.current = container.scrollHeight;
     isPaginatingRef.current = true;

     try {
       await fetchNextPage();
     } finally {
       // Reset pagination flag in next tick (after layout effect runs)
       setTimeout(() => { isPaginatingRef.current = false; }, 0);
     }
   }, [hasNextPage, isFetchingNextPage, fetchNextPage, scrollRef]);

  // ===== SCROLL HANDLER =====
  // NOTE: declared AFTER `handleLoadMore` so the dependency array
  // doesn't trigger TS2448 ("used before declaration"). The scroll
  // handler is attached to the container DOM node in JSX below, so
  // ordering of the callback declaration here is purely a TS-safety
  // concern — there's no observable runtime difference.
  
   const handleScroll = useCallback(() => {
     isAtBottomRef.current = checkIsAtBottom();
     // Fallback: trigger loadMore when scrolled near top (in case
     // IntersectionObserver is killed by a re-render).
     if (scrollTimeoutRef.current) clearTimeout(scrollTimeoutRef.current);
     scrollTimeoutRef.current = setTimeout(() => {
       const container = scrollRef.current;
       if (container && container.scrollTop < 200 && hasNextPage && !isFetchingNextPage && !isPaginatingRef.current) {
         void handleLoadMore();
       }
     }, 150);
   }, [checkIsAtBottom, hasNextPage, isFetchingNextPage, handleLoadMore, isAtBottomRef, scrollRef]);

  // Intersection Observer
  //
  // F4 fix: previously the effect early-returned when an observer
  // already existed (`if (observerRef.current) return;`), which meant
  // that after a `chatId` change the observer kept invoking a STALE
  // `handleLoadMore` closure (the one captured when the observer was
  // first created). The new `handleLoadMore` (with the new chatId,
  // new `hasNextPage`, etc.) was never wired up.
  //
  // Fix: keep `handleLoadMore` in a ref and always recreate the
  // observer whenever `chatId` or `hasNextPage` changes (cleanup
  // disconnects the old one). The observer callback reads through
  // the ref so it always invokes the latest version.
  const handleLoadMoreRef = useRef(handleLoadMore);
  useEffect(() => {
    handleLoadMoreRef.current = handleLoadMore;
  }, [handleLoadMore]);

  useEffect(() => {
    const topEl = topObserverRef.current;
    const scrollEl = scrollRef.current;

    if (!topEl || !scrollEl || !hasNextPage) {
      if (observerRef.current) {
        observerRef.current.disconnect();
        observerRef.current = null;
      }
      return;
    }

    const obs = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];

        if (entry?.isIntersecting) {
          // Always invoke the latest handleLoadMore via the ref —
          // avoids stale-closure bug after chat change.
          void handleLoadMoreRef.current();
        }
      },
      { root: scrollEl, threshold: 0, rootMargin: '500px 0px 0px 0px' }
    );

    obs.observe(topEl);
    observerRef.current = obs;

    return () => {
      obs.disconnect();
      observerRef.current = null;
    };
  }, [chatId, hasNextPage, scrollRef, topObserverRef]);

  // ===== Scroll restoration =====

  useLayoutEffect(() => {
    if (!isPaginatingRef.current) return;

    const container = scrollRef.current;
    if (!container) {
      return;
    }

    const oldHeight = savedScrollHeightRef.current;
    const newHeight = container.scrollHeight;
    const diff = newHeight - oldHeight;

    if (diff > 0) {
      container.scrollTop += diff;
    }

    savedScrollHeightRef.current = 0;
    // Baseline reset: this synchronous compensation already re-pinned the
    // viewport content; the rAF anchor loop must re-baseline instead of
    // compensating the same shift a second time.
    scrollAnchorRef.current = null;
  }, [allMessagesLength, scrollAnchorRef, scrollRef]);

  return {
    isPaginatingRef,
    savedScrollHeightRef,
    scrollTimeoutRef,
    handleLoadMore,
    handleScroll,
  };
}
