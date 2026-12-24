/**
 * Loading skeleton for the chat list. Extracted from ChatList.tsx
 * (RULES.md §1.11).
 */

import { Skeleton } from '@/components/ui/skeleton';

export function ChatListSkeleton() {
  return (
    <div className="flex flex-col h-full p-3">
      {/* Skeleton поиска */}
      <div className="relative mb-3">
        <Skeleton className="h-9 w-full rounded-lg" />
      </div>

      {/* Skeleton списка чатов */}
      <div className="flex-1 space-y-2">
        {Array.from({ length: 5 }).map((_, i) => (
          <div key={i} className="flex items-center gap-2 p-2">
            <Skeleton className="h-10 w-10 rounded-full" />
            <div className="flex-1 space-y-1">
              <Skeleton className="h-4 w-24" />
              <Skeleton className="h-3 w-full" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
