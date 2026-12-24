/**
 * Swipe-to-switch-folder-tab gesture for the mobile chat list.
 * Extracted from ChatList.tsx (RULES.md §1.11).
 *
 * Tracks touch start position; on touchend, if the horizontal swipe
 * dominates and exceeds the threshold, moves to the previous/next folder
 * tab. Coexists with pull-to-refresh (which only triggers on vertical
 * pulls from the top).
 */

import { useCallback, useRef } from 'react';

import type { StoredFolder } from '@/lib/messages/db';

import { computeFolderSwipe } from './MobileFolderTabs';

export interface UseFolderSwipeParams {
  folders: StoredFolder[];
  selectedFolderId: string | null;
  selectFolder: (folderId: string | null) => void;
}

export function useFolderSwipe({ folders, selectedFolderId, selectFolder }: UseFolderSwipeParams) {
  const touchStartX = useRef<number | null>(null);
  const touchStartY = useRef<number | null>(null);

  const handleTouchStart = useCallback((e: React.TouchEvent) => {
    touchStartX.current = e.touches[0]?.clientX ?? null;
    touchStartY.current = e.touches[0]?.clientY ?? null;
  }, []);

  const handleTouchEnd = useCallback((e: React.TouchEvent) => {
    if (touchStartX.current === null || touchStartY.current === null) return;
    const endX = e.changedTouches[0]?.clientX ?? touchStartX.current;
    const endY = e.changedTouches[0]?.clientY ?? touchStartY.current;
    const dx = endX - touchStartX.current;
    const dy = endY - touchStartY.current;
    touchStartX.current = null;
    touchStartY.current = null;

    const next = computeFolderSwipe(dx, dy, folders, selectedFolderId);
    if (next !== undefined) selectFolder(next);
  }, [folders, selectedFolderId, selectFolder]);

  return { handleTouchStart, handleTouchEnd };
}
