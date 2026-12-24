// frontend/src/hooks/use-chat-mute.ts
import { useEffect, useState } from 'react';

import { t } from '@/i18n';
import { isChatEffectivelyMuted } from '@/services/notifications';
import type { Chat } from '@/types';

/**
 * Эффективный мьют чата с живым countdown.
 *
 * `chat.isMuted` в UI-состоянии может быть «просроченным» (mutedUntil в
 * прошлом) — backend отдаёт уже гашеное значение при следующем getChats,
 * но между обновлениями списка UI должен считать сам (lazy expiry).
 *
 * useChatMuteState дополнительно ставит таймер на момент истечения мьюта
 * и форсит ре-ренд (иконка колокольчика гаснет ровно в срок).
 */

export function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}

export interface ChatMuteState {
  isMuted: boolean;
  /** ISO/epoch истечения, если мьют не навсегда */
  mutedUntil: number | null;
  /** true = мьют без срока */
  mutedForever: boolean;
  /** Human-readable остаток («2 ч 5 мин») */
  remainingLabel: string | null;
}

function formatRemaining(ms: number): string {
  const totalMinutes = Math.max(1, Math.round(ms / 60000));
  if (totalMinutes < 60) return t('mute.remaining.minutes', { count: totalMinutes });
  const totalHours = Math.floor(totalMinutes / 60);
  if (totalHours < 24) {
    const minutes = totalMinutes % 60;
    return minutes > 0
      ? t('mute.remaining.hoursMinutes', { hours: totalHours, minutes })
      : t('mute.remaining.hours', { count: totalHours });
  }
  const days = Math.floor(totalHours / 24);
  const hours = totalHours % 24;
  return hours > 0
    ? t('mute.remaining.daysHours', { days, hours })
    : t('mute.remaining.days', { count: days });
}

export function useChatMuteState(chat: Chat | null | undefined): ChatMuteState {
  const mutedUntilRaw = chat?.mutedUntil ?? null;
  // 500ms tick только пока мьют активен и истекает скоро; иначе редкий тик.
  const isMuted = chat ? isChatEffectivelyMuted(chat, Date.now()) : false;
  const hasFiniteExpiry = isMuted && mutedUntilRaw !== null && mutedUntilRaw !== undefined;
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!hasFiniteExpiry) return;
    const until = typeof mutedUntilRaw === 'string'
      ? new Date(mutedUntilRaw).getTime()
      : (mutedUntilRaw as number);
    if (Number.isNaN(until)) return;
    const ms = until - Date.now();
    if (ms <= 0) {
      setNow(Date.now());
      return;
    }
    // Тик не чаще раза в секунду, но ровно до истечения
    const id = setInterval(() => setNow(Date.now()), Math.min(1000, Math.max(250, ms)));
    return () => clearInterval(id);
  }, [hasFiniteExpiry, mutedUntilRaw]);

  if (!chat || !isMuted) {
    return { isMuted: false, mutedUntil: null, mutedForever: false, remainingLabel: null };
  }

  if (!hasFiniteExpiry) {
    return { isMuted: true, mutedUntil: null, mutedForever: true, remainingLabel: null };
  }

  const until = typeof mutedUntilRaw === 'string'
    ? new Date(mutedUntilRaw).getTime()
    : (mutedUntilRaw as number);
  if (Number.isNaN(until) || until <= now) {
    return { isMuted: false, mutedUntil: null, mutedForever: false, remainingLabel: null };
  }
  return {
    isMuted: true,
    mutedUntil: until,
    mutedForever: false,
    remainingLabel: formatRemaining(until - now),
  };
}
