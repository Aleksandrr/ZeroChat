/**
 * ScheduleSendDialog — "Отправить позже" (feature: delayed messages,
 * owner directive 2026-09-21: entry via right-click / long-press on the
 * send button).
 *
 * Native datetime-local picker + quick presets (no new dependency —
 * RULES.md §4.4). The confirm flow encrypts the draft ONCE through the
 * normal E2EE path and hands the server a ciphertext envelope + sendAt.
 */

import { CalendarClock, Loader2 } from 'lucide-react';
import type React from 'react';
import { useEffect, useState } from 'react';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { t } from '@/i18n';

/** UI bounds (mirrors the server-side command validation). */
const MIN_DELAY_MS = 60_000; // 1 minute — the dialog itself enforces a sane floor
const MAX_DELAY_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

interface ScheduleSendDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The trimmed draft content to schedule. */
  content: string;
  onConfirm: (sendAt: number) => Promise<void>;
}

function toLocalInputValue(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export const ScheduleSendDialog: React.FC<ScheduleSendDialogProps> = ({
  open,
  onOpenChange,
  content,
  onConfirm,
}) => {
  const [datetimeValue, setDatetimeValue] = useState('');
  const [isScheduling, setIsScheduling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Bounds recomputed on every open (the input min/max must track "now").
  const [minInput, setMinInput] = useState('');
  const [maxInput, setMaxInput] = useState('');

  // Reset state on open; prefill with "in one hour".
  useEffect(() => {
    if (open) {
      setDatetimeValue(toLocalInputValue(new Date(Date.now() + 60 * 60 * 1000)));
      setMinInput(toLocalInputValue(new Date(Date.now() + MIN_DELAY_MS)));
      setMaxInput(toLocalInputValue(new Date(Date.now() + MAX_DELAY_MS)));
      setError(null);
      setIsScheduling(false);
    }
  }, [open]);

  const sendAtFromValue = (): number | null => {
    if (!datetimeValue) return null;
    const parsed = new Date(datetimeValue).getTime();
    return Number.isFinite(parsed) ? parsed : null;
  };

  const applyPreset = (delayMs: number | 'tomorrow9') => {
    if (delayMs === 'tomorrow9') {
      const d = new Date();
      d.setDate(d.getDate() + 1);
      d.setHours(9, 0, 0, 0);
      setDatetimeValue(toLocalInputValue(d));
      return;
    }
    setDatetimeValue(toLocalInputValue(new Date(Date.now() + delayMs)));
    setError(null);
  };

  const handleConfirm = async () => {
    const sendAt = sendAtFromValue();
    if (sendAt === null) {
      setError(t('scheduled.invalidTime'));
      return;
    }
    if (sendAt < Date.now() + 10_000) {
      setError(t('scheduled.tooSoon'));
      return;
    }
    if (sendAt > Date.now() + MAX_DELAY_MS) {
      setError(t('scheduled.tooFar'));
      return;
    }

    setIsScheduling(true);
    setError(null);
    try {
      await onConfirm(sendAt);
      onOpenChange(false);
    } catch (err) {
      setError((err as Error).message || t('scheduled.scheduleFailed'));
    } finally {
      setIsScheduling(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !isScheduling && onOpenChange(next)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <CalendarClock className="h-5 w-5 text-primary" aria-hidden="true" />
            {t('scheduled.title')}
          </DialogTitle>
          <DialogDescription>{t('scheduled.description')}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-2">
          {/* Quick presets */}
          <div className="grid grid-cols-3 gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => applyPreset(60 * 60 * 1000)}>
              {t('scheduled.inOneHour')}
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={() => applyPreset(3 * 60 * 60 * 1000)}>
              {t('scheduled.inThreeHours')}
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={() => applyPreset('tomorrow9')}>
              {t('scheduled.tomorrowMorning')}
            </Button>
          </div>

          {/* Custom datetime */}
          <div className="space-y-2">
            <label htmlFor="schedule-datetime" className="text-sm font-medium">
              {t('scheduled.datetimeLabel')}
            </label>
            <Input
              id="schedule-datetime"
              type="datetime-local"
              value={datetimeValue}
              min={minInput}
              max={maxInput}
              onChange={(e) => {
                setDatetimeValue(e.target.value);
                setError(null);
              }}
              disabled={isScheduling}
            />
          </div>

          {/* Draft preview — one line, muted */}
          {content && (
            <p className="text-sm text-muted-foreground truncate border-l-2 pl-2" aria-hidden="true">
              {content}
            </p>
          )}

          {error && (
            <div className="text-sm text-destructive" role="alert">{error}</div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={isScheduling}>
            {t('common.cancel')}
          </Button>
          <Button onClick={() => void handleConfirm()} disabled={isScheduling || !datetimeValue}>
            {isScheduling && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            {t('scheduled.confirm')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
