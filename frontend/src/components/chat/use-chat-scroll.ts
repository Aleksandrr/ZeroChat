/**
 * Scroll machinery for the virtualized chat message list: bottom-stick
 * on chat open, scroll-settle after programmatic jumps, the rAF anchor
 * stabilizer (compensates measurement-driven layout shifts), the
 * virtualizer desync guard and the adaptive height EMA.
 * Extracted from ChatMessages.tsx (RULES.md §1.11); logic verbatim.
 */

import type { Virtualizer } from '@tanstack/react-virtual';
import { useCallback, useEffect, useRef } from 'react';

import type { ChatMessageItem } from './chat-message-utils';
import { findMessageElement, normalizeMessageId } from './chat-message-utils';

export const SCROLL_BOTTOM_THRESHOLD = 50;

export interface UseChatScrollParams {
  scrollRef: React.RefObject<HTMLDivElement | null>;
  chatId: string | undefined;
  loadAround: ((messageId: string) => Promise<number | null>) | undefined;
}

export function useChatScroll({ scrollRef, chatId, loadAround }: UseChatScrollParams) {
  const isAtBottomRef = useRef(true);
  const checkIsAtBottom = useCallback((): boolean => {
    const container = scrollRef.current;
    if (!container) return false;
    const { scrollTop, scrollHeight, clientHeight } = container;
    return scrollHeight - scrollTop - clientHeight <= SCROLL_BOTTOM_THRESHOLD;
  }, [scrollRef]);

  // Replay a synthetic 'scroll' event so the virtualizer re-reads the
  // container's real scrollTop. Programmatic scrolls (scrollTo /
  // scrollIntoView / `scrollTop +=` corrections) do not reliably produce a
  // native scroll event in every engine, leaving the virtualizer rendering
  // a stale range (the "каша после F5" symptom). Dispatching a synthetic
  // event is idempotent — the library bails internally when its state
  // already matches the element.
  const syncVirtualizerScroll = useCallback(() => {
    const c = scrollRef.current;
    if (c) c.dispatchEvent(new Event('scroll'));
  }, [scrollRef]);

  const scrollToBottom = useCallback((smooth = false) => {
    const container = scrollRef.current;
    if (!container) return;
    container.scrollTo({ top: container.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
    if (!smooth) {
      // 'auto' scrolls should be reflected in the virtualizer immediately;
      // smooth scrolls get a follow-up sync from the rAF resync guard.
      syncVirtualizerScroll();
    }
    isAtBottomRef.current = true;
  }, [syncVirtualizerScroll, scrollRef]);

  // ===== BOTTOM STICK (chat open / return to chat) =====
  // scrollToBottom() targets the scrollHeight known at call time, but the
  // virtualizer measures items lazily — the total height keeps GROWING for
  // several hundred ms after first paint (initial estimate per item vs real
  // bubble heights). A one-shot scrollTo therefore lands mid-history
  // ("open chat → stuck in the middle of old messages", scrollHeight at
  // call time ≈ viewport bottom). Telegram-style fix: stay PINNED to the
  // bottom for a short window after chat open, re-scrolling whenever the
  // content grows, until the user scrolls manually.
  const stickToBottomUntilRef = useRef(0);
  const userScrollDetectedRef = useRef(false);

  // Scroll-settle target: after a programmatic scrollToMessage, keep
  // centering the target element for a short window — scrollToIndex uses
  // ESTIMATED offsets for unmeasured items, so the first landing can be
  // off by hundreds of px on freshly opened chats. The settle loop nudges
  // scrollTop by the measured delta each frame until the target is
  // centered (or the window expires / the user scrolls). When the target
  // is not yet rendered (virtualized out), it re-issues an instant
  // scrollToIndex so the virtualizer converges onto the target range.
  const settleScrollTargetRef = useRef<{ messageId: string; index: number; until: number } | null>(null);

  const stickToBottom = useCallback((durationMs = 1200) => {
    stickToBottomUntilRef.current = performance.now() + durationMs;
    userScrollDetectedRef.current = false;
    scrollToBottom(false);
  }, [scrollToBottom]);

  const cancelBottomStick = useCallback(() => {
    stickToBottomUntilRef.current = 0;
  }, []);

  // ===== REFS FOR LATE-DECLARED VALUES =====
  // `listItems` and `virtualizer` are declared further down (after the
  // useVirtualizer call), but `scrollToMessage` and `handleScroll` need
  // to reference them. We use refs so the early-declared callbacks read
  // the latest values without TS "used before declaration" errors and
  // without re-creating the callback identities on every render.
  const listItemsRef = useRef<ChatMessageItem[]>([]);
  const virtualizerRef = useRef<Virtualizer<HTMLDivElement, Element> | null>(null);
  // Running average of measured item heights (EMA), used as the
  // estimateSize for never-measured items.
  const avgItemHeightRef = useRef(64);
  // Scroll anchor: the item the viewport is visually pinned to. While it
  // stays mounted, any change of its `start` offset means content above the
  // viewport was re-measured/resized — we compensate scrollTop by the
  // same delta so the visible content stays visually pinned.
  const scrollAnchorRef = useRef<{ key: number | string; start: number } | null>(null);

  // Shared scroll stabilizer: pins the viewport to the anchored item by
  // compensating any shift of its `start` offset. Called BOTH from the
  // virtualizer's onChange (synchronous with measurement updates — fires
  // before paint, so the shift and the compensation land in the same
  // frame and are invisible) and from the rAF loop below (covers anything
  // onChange misses). Both callers share the same baseline, so a shift is
  // never compensated twice.
  const stabilizeScroll = useCallback((inst: Virtualizer<HTMLDivElement, Element>) => {
    const c = scrollRef.current;
    if (!c) return;
    const items = inst.getVirtualItems();
    if (items.length === 0) {
      scrollAnchorRef.current = null;
      return;
    }
    const prev = scrollAnchorRef.current;
    if (prev) {
      // Anchor by key ANYWHERE in the mounted range (not just topmost
      // visible) — this closes the one-frame gap when the topmost visible
      // message changes identity mid-shift.
      const anchored = items.find(it => it.key === prev.key);
      if (anchored) {
        const delta = anchored.start - prev.start;
        if (Math.abs(delta) > 0.5 && Math.abs(delta) < 100000) {
          c.scrollTop += delta;
        }
        scrollAnchorRef.current = { key: prev.key, start: anchored.start };
        return;
      }
      // Anchored item unmounted (user scrolled past it) — re-baseline.
    }
    const vis = items.find(it => it.start + it.size > c.scrollTop) ?? items[0]!;
    scrollAnchorRef.current = { key: vis.key as number | string, start: vis.start };
  }, [scrollRef]);

  // F5 (silent scroll-to-unloaded):
  //
  // Behaviour, in priority order:
  //   1. If the target message is currently rendered in the DOM
  //      (data-message-id selector) → scrollIntoView. Fast path, no
  //      async work.
  //   2. Else if it's in the virtualizer's known item list but
  //      virtualized out → `virtualizer.scrollToIndex(idx, center)`.
  //   3. Else the message is outside the loaded page. Call
  //      `loadAround(messageId)` which fetches ~30 messages on each
  //      side from IndexedDB, merges them into `useMessages` state,
  //      and returns the target's index in the new sorted array. Then
  //      wait one animation frame for the virtualizer to re-render
  //      and `scrollToIndex(idx, { align: 'center', behavior: 'auto' })`.
  //
  // NO toasts. NO spinners. NO user-facing indication. If the message
  // isn't found in IndexedDB either, we silently no-op (matching the
  // "как в ТГ" requirement from the user). Errors are logged to
  // console only.
  const scrollToMessage = useCallback(async (messageId: string, smooth = false) => {
    const container = scrollRef.current;
    if (!container) return;

    // A programmatic scroll to a specific message cancels any active
    // bottom-stick (they would fight each other).
    cancelBottomStick();

    // Arm the settle loop: keep nudging the viewport until the target is
    // actually centered (covers virtualizer estimate drift on far jumps).
    const targetNorm = normalizeMessageId(messageId);
    const targetIndex = listItemsRef.current.findIndex(
      it => it.type === 'message' && it.message && normalizeMessageId(it.message.id) === targetNorm
    );
    settleScrollTargetRef.current = {
      messageId: targetNorm,
      index: targetIndex,
      until: performance.now() + 1500,
    };

    // 1. DOM fast path
    const el = container.querySelector(`[data-message-id="${messageId}"]`) as HTMLElement | null;
    if (el) {
      el.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: 'center' });
      if (!smooth) syncVirtualizerScroll();
      return;
    }

    const virtualizer = virtualizerRef.current;

    // 2. Virtualizer index lookup (item is in the list but virtualized out)
    if (virtualizer) {
      if (targetIndex >= 0) {
        virtualizer.scrollToIndex(targetIndex, { align: 'center', behavior: smooth ? 'smooth' : 'auto' });
        return;
      }
    }

    // 3. Silent load-around. `loadAround` is owned by `useMessages` and
    //    handles IndexedDB fetch + merge into the hook's state. Returns
    //    the new index of the target message, or null if it doesn't
    //    exist in this chat's local DB.
    if (!loadAround || !chatId) return;

    try {
      const newIdx = await loadAround(messageId);
      if (newIdx === null) return; // not in DB — silent no-op

      // Wait one frame for the virtualizer to re-render with the new
      // messages, then scroll. Use 'auto' (not 'smooth') so the jump
      // is instant — matches Telegram's UX where the scroll happens
      // in a single frame after the message window is loaded.
      requestAnimationFrame(() => {
        const v = virtualizerRef.current;
        if (v) {
          v.scrollToIndex(newIdx, { align: 'center', behavior: 'auto' });
        }
      });
    } catch (err) {
      console.error('[ChatMessages] scrollToMessage silent-load failed:', err);
    }
  }, [chatId, loadAround, cancelBottomStick, syncVirtualizerScroll, scrollRef]);

  // ===== SCROLL ANCHOR STABILIZER (rAF loop) =====
  // TanStack Virtual measures items lazily as they mount. When the user
  // scrolls UP, previously-unseen items enter the mounted range and get
  // their real height — replacing the estimate. Every correction above
  // the viewport shifts the content below it (both directions: short
  // bubbles shrink, long ones grow), which visually slides the messages
  // the user is reading by up to ~200px per wheel step. Native
  // overflow-anchor is disabled (virtualized nodes unmount), so we
  // emulate Telegram-grade anchoring ourselves: while the topmost VISIBLE
  // item keeps its identity, any change of its `start` offset is a layout
  // shift above the viewport — compensate scrollTop by the exact delta.
  // This also covers image/attachment late loads and post-prepend
  // measurement corrections. User-driven scrolling is never compensated
  // (it changes scrollTop, not item.start).
  useEffect(() => {
    let raf = 0;
    let lastResync = 0;
    const step = () => {
      raf = requestAnimationFrame(step);
      const v = virtualizerRef.current;
      const c = scrollRef.current;
      if (!v || !c) return;

      // BOTTOM-STICK ENFORCEMENT. While the stick window is active (chat
      // just opened / returned to) and the user hasn't scrolled manually,
      // keep the viewport glued to the bottom as the virtualizer measures
      // real item heights and the total height grows.
      if (
        performance.now() < stickToBottomUntilRef.current &&
        !userScrollDetectedRef.current
      ) {
        const distFromBottom = c.scrollHeight - c.scrollTop - c.clientHeight;
        if (distFromBottom > 2) {
          c.scrollTop = c.scrollHeight;
          c.dispatchEvent(new Event('scroll'));
        }
      }

      // SCROLL-SETTLE ENFORCEMENT. After scrollToMessage, center the target
      // element by its MEASURED position (corrects estimate-drift landings,
      // including after loadAround merges a new page and re-measures).
      const settle = settleScrollTargetRef.current;
      if (settle) {
        if (performance.now() > settle.until) {
          settleScrollTargetRef.current = null;
        } else {
          const el = findMessageElement(c, settle.messageId);
          if (el) {
            const rect = el.getBoundingClientRect();
            const cRect = c.getBoundingClientRect();
            const delta = (rect.top + rect.height / 2) - (cRect.top + cRect.height / 2);
            if (Math.abs(delta) > 4) {
              c.scrollTop += delta;
              c.dispatchEvent(new Event('scroll'));
            } else {
              // Target is centered — settle complete.
              settleScrollTargetRef.current = null;
            }
          } else if (settle.index >= 0) {
            // Target not rendered yet (virtualized out after an estimate-drift
            // landing) — re-issue an INSTANT scrollToIndex so the virtualizer
            // re-targets the correct range. Converges within a few frames.
            v.scrollToIndex(settle.index, { align: 'center', behavior: 'auto' });
          }
        }
      }

      // VIRTUALIZER OFFSET/RANGE DESYNC GUARD.
      // The virtualizer only recalculates its visible range when it receives
      // a 'scroll' event (or an explicit notify). Several real-world paths
      // break that assumption:
      //   * programmatic scrolls (scrollToBottom / scrollToMessage / the
      //     stabilizer's `scrollTop += delta`) do not reliably fire a scroll
      //     event in every engine,
      //   * content-driven scroll adjustments (applyScrollAdjustment in
      //     virtual-core) update `scrollOffset` directly WITHOUT
      //     recalculating the rendered range,
      //   * measurement-driven scrollHeight changes silently re-clamp
      //     scrollTop.
      // A desynced virtualizer keeps rendering the range that matches its
      // stale internal state (e.g. items 0..12 while the user is at the
      // bottom) — the "каша после F5" symptom: wrong messages, "missing"
      // messages and broken pagination until the next user scroll.
      // Self-heal: replay a synthetic scroll event whenever the virtualizer
      // disagrees with the element, plus a cheap periodic resync (the
      // library bails out internally when everything is already consistent,
      // so the periodic dispatch is a no-op in the steady state).
      const offsetDesynced = Math.abs((v.scrollOffset ?? 0) - c.scrollTop) > 2;
      const now = performance.now();
      if (offsetDesynced || now - lastResync > 250) {
        lastResync = now;
        c.dispatchEvent(new Event('scroll'));
      }

      const items = v.getVirtualItems();
      if (items.length > 0) {
        // Adaptive estimate: EMA over the real heights of mounted items.
        let sizeSum = 0;
        for (const it of items) sizeSum += it.size;
        const mean = sizeSum / items.length;
        if (mean > 8 && mean < 2000) {
          avgItemHeightRef.current = avgItemHeightRef.current * 0.85 + mean * 0.15;
        }
      }

      // Shared (idempotent) compensation + baseline update.
      stabilizeScroll(v);
    };
    raf = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(raf);
      scrollAnchorRef.current = null;
      stickToBottomUntilRef.current = 0;
      settleScrollTargetRef.current = null;
    };
  }, [chatId, stabilizeScroll, scrollRef]);

  // Cancel the bottom-stick as soon as the USER scrolls manually.
  // Programmatic scrollTop assignments do NOT fire these events, so only
  // genuine user input (wheel / touch / keyboard) breaks the pin. The
  // scroll-settle target is cancelled by the same gesture — user intent
  // always wins over programmatic positioning.
  useEffect(() => {
    const c = scrollRef.current;
    if (!c) return;
    const cancel = () => {
      userScrollDetectedRef.current = true;
      settleScrollTargetRef.current = null;
    };
    c.addEventListener('wheel', cancel, { passive: true });
    c.addEventListener('touchmove', cancel, { passive: true });
    c.addEventListener('keydown', cancel);
    return () => {
      c.removeEventListener('wheel', cancel);
      c.removeEventListener('touchmove', cancel);
      c.removeEventListener('keydown', cancel);
    };
  }, [chatId, scrollRef]);

  return {
    // callbacks
    checkIsAtBottom,
    syncVirtualizerScroll,
    scrollToBottom,
    stickToBottom,
    cancelBottomStick,
    stabilizeScroll,
    scrollToMessage,
    // refs shared with the virtualizer setup and event effects
    isAtBottomRef,
    stickToBottomUntilRef,
    userScrollDetectedRef,
    settleScrollTargetRef,
    scrollAnchorRef,
    listItemsRef,
    virtualizerRef,
    avgItemHeightRef,
  };
}
