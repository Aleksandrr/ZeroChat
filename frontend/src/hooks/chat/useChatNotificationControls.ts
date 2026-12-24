// frontend/src/hooks/chat/useChatNotificationControls.ts
import { useCallback, useMemo } from 'react';

import { useChat } from '@/contexts';
import { useChatMuteState } from '@/hooks/use-chat-mute';
import { useNotificationSettingsStore } from '@/stores/notification-settings-store';
import type { Chat } from '@/types';

/**
 * Per-chat настройки уведомлений (как в нормальных мессенджерах):
 *  - Полный mute чата (серверный, chat.mute через command bus):
 *    1 час / 8 часов / 2 дня / навсегда
 *  - «Без звука» — локальный per-chat override звука (per-device)
 *
 * Используется из ChatHeader (подменю «Уведомления») и GroupChatInfo
 * (секция «Уведомления»).
 */

export type MuteDuration = '1h' | '8h' | '2d' | 'forever';

const MUTE_DURATION_MS: Record<Exclude<MuteDuration, 'forever'>, number> = {
  '1h': 3600_000,
  '8h': 8 * 3600_000,
  '2d': 48 * 3600_000,
};

export interface ChatNotificationControls {
  /** Действующий мьют (с учётом lazy expiry + countdown) */
  isMuted: boolean;
  mutedForever: boolean;
  /** Остаток времени мьюта («2 ч 5 мин») */
  remainingLabel: string | null;
  /** Per-chat override звука: null = наследовать глобальную настройку */
  soundOverride: boolean | null;
  /** Эффективный звук для этого чата (глобал + override) */
  soundEnabled: boolean;
  mute: (duration: MuteDuration) => Promise<void>;
  unmute: () => Promise<void>;
  setSoundOverride: (sound: boolean | null) => void;
}

export function useChatNotificationControls(chatParam: Chat | null | undefined): ChatNotificationControls {
  const { muteChat, unmuteChat, chats } = useChat();
  // Живое состояние чата из контекста (свежие мьют-флаги после optimistic
  // update) с фолбэком на переданный объект.
  const liveChat = useMemo(() => {
    if (!chatParam) return null;
    return chats.find(c => c.id === chatParam.id) ?? chatParam;
  }, [chats, chatParam]);
  const muteState = useChatMuteState(liveChat);
  const soundOverride = useNotificationSettingsStore((s) => (chatParam ? s.perChat[chatParam.id]?.sound ?? null : null));
  const setPerChat = useNotificationSettingsStore((s) => s.setPerChat);
  const clearPerChat = useNotificationSettingsStore((s) => s.clearPerChat);
  const globalSound = useNotificationSettingsStore((s) => s.global.sound);

  const chatId = chatParam?.id;

  const mute = useCallback(async (duration: MuteDuration) => {
    if (!chatId) return;
    const until = duration === 'forever' ? null : Date.now() + MUTE_DURATION_MS[duration];
    await muteChat(chatId, until);
  }, [chatId, muteChat]);

  const unmute = useCallback(async () => {
    if (!chatId) return;
    await unmuteChat(chatId);
  }, [chatId, unmuteChat]);

  const setSoundOverride = useCallback((sound: boolean | null) => {
    if (!chatId) return;
    if (sound === null) {
      clearPerChat(chatId);
    } else {
      setPerChat(chatId, { sound });
    }
  }, [chatId, clearPerChat, setPerChat]);

  return useMemo(() => ({
    isMuted: muteState.isMuted,
    mutedForever: muteState.mutedForever,
    remainingLabel: muteState.remainingLabel,
    soundOverride,
    soundEnabled: globalSound && (soundOverride ?? true),
    mute,
    unmute,
    setSoundOverride,
  }), [muteState, soundOverride, globalSound, mute, unmute, setSoundOverride]);
}
