/**
 * MessageBubble meta row: time / pin / scheduled icon / delivery status
 * marks / edited flag. Extracted from MessageBubble.tsx (RULES.md §1.11).
 */

import { Pin } from 'lucide-react';
import type React from 'react';

import { t } from '@/i18n';
import { formatTime } from '@/lib/datetime';
import { cn } from '@/lib/utils';
import type { Message } from '@/types';

import { normalizeMessageStatus } from './message-bubble-utils';
import { ScheduledMetaIcon } from './scheduled-badges';

interface MessageBubbleMetaProps {
  message: Message;
  isOwn: boolean;
  /** The author's own message still waiting for its sendAt. */
  isScheduled: boolean;
  /** metadata.scheduledAt (epoch ms) — null when absent. */
  scheduledAtMs: number | null;
}

export const MessageBubbleMeta: React.FC<MessageBubbleMetaProps> = ({
  message,
  isOwn,
  isScheduled,
  scheduledAtMs,
}) => (
  <div
    className={cn(
      'absolute bottom-1 right-2 flex items-center gap-1 text-[10px] select-none',
      isOwn ? 'text-primary-foreground/95' : 'text-foreground/70',
    )}
  >
    <span>{formatTime(message.createdAt)}</span>
    {message.isPinned && <Pin className="w-3 h-3" />}
    {isScheduled && scheduledAtMs !== null && <ScheduledMetaIcon scheduledAtMs={scheduledAtMs} />}
    {isOwn && message.status && !isScheduled && (
      <span
        className={cn(
          normalizeMessageStatus(message.status) === 'read' ? 'text-primary' : 'text-muted-foreground',
        )}
      >
        {/* U7: normalize status (handles both 'SENT' and 'sent' etc.) */}
        {(() => {
          switch (normalizeMessageStatus(message.status)) {
            case 'sending': return '○';
            case 'sent': return '✓';
            case 'delivered': return '✓✓';
            case 'read': return '✓✓';
            case 'failed': return '✗';
            default: return null;
          }
        })()}
      </span>
    )}
    {message.isEdited && <span>{t('message.edited')}</span>}
  </div>
);
