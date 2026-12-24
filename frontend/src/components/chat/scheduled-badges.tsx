/**
 * Scheduled-message visual bits (feature: delayed messages).
 *
 * Extracted from MessageBubble.tsx (RULES.md §1.11): the meta-row
 * calendar icon and the "Запланировано на …" strip with the cancel
 * action — rendered only for the author's own messages that are still
 * in the 'scheduled' state.
 */

import { CalendarClock } from 'lucide-react';
import type React from 'react';

import { t } from '@/i18n';
import { formatDateShort, formatTime } from '@/lib/datetime';

export function formatScheduledAt(scheduledAtMs: number): string {
  return `${formatDateShort(scheduledAtMs)}, ${formatTime(scheduledAtMs)}`;
}

/** Compact calendar icon for the bubble's meta row (time/pin/status). */
export const ScheduledMetaIcon: React.FC<{ scheduledAtMs: number }> = ({ scheduledAtMs }) => (
  <span
    className="flex items-center gap-0.5"
    title={t('scheduled.scheduledAt', { time: formatScheduledAt(scheduledAtMs) })}
  >
    <CalendarClock className="w-3 h-3" aria-hidden="true" />
  </span>
);

/** Footer strip: sendAt line + cancel button (author, while pending). */
export const ScheduledFooter: React.FC<{
  scheduledAtMs: number;
  isCancelling: boolean;
  onCancel: () => void;
}> = ({ scheduledAtMs, isCancelling, onCancel }) => (
  <div className="mt-1 flex items-center justify-between gap-2 text-[10px] select-none">
    <span className="flex items-center gap-1 opacity-90">
      <CalendarClock className="w-3 h-3" aria-hidden="true" />
      {t('scheduled.scheduledAt', { time: formatScheduledAt(scheduledAtMs) })}
    </span>
    <button
      type="button"
      onClick={onCancel}
      disabled={isCancelling}
      className="rounded-xs underline underline-offset-2 opacity-80 transition-opacity hover:opacity-100 focus-visible:outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50"
    >
      {t('scheduled.cancelAction')}
    </button>
  </div>
);
