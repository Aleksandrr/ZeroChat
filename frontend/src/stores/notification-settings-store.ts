/**
 * NotificationSettingsStore — единственный источник правды для поведения
 * уведомлений в рантайме (feature: notifications/mutes).
 *
 * Почему отдельный стор, а не ui-store.settings:
 *  - сервис уведомлений читает настройки ВНЕ React (в обработчике WS-сообщения);
 *  - настройки, специфичные только для уведомлений (previews/dnd/per-chat),
 *    не должны раздувать UserSettings-схему валидации;
 *  - master-тумблеры global.master/sound зеркалируют UserSettings.
 *    notifications/sound (один источник для UI-тумблеров в SettingsDialog),
 *    поэтому двойной персистентности не возникает.
 *
 * Структура (финальная генерация):
 *  - global: мастер-тумблер, звук + мелодия, превью, каналы (dm/groups),
 *    вибрация, «не беспокоить» (dndUntil);
 *  - perChat: локальные per-device оверрайды (например, «без звука» для
 *    конкретного чата — в отличие от полного мьюта, это не серверное
 *    состояние и не синхронизируется между устройствами).
 *
 * Персистентность: localStorage через zustand/persist (ключ
 * 'zerochat-notification-settings', v2). При logout — reset() вручную.
 */

import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

import { NOTIFICATION_SOUNDS, type NotificationSoundName } from '@/services/notifications/sound';

export type { NotificationSoundName };

export interface GlobalNotificationSettings {
  /** Master-тумблер: показывать ли уведомления вообще (зеркало settings.notifications) */
  master: boolean;
  /** Проигрывать звук при уведомлении (зеркало settings.sound) */
  sound: boolean;
  /** Какую мелодию играть */
  soundName: NotificationSoundName;
  /** Показывать текст/тип сообщения в теле уведомления (иначе «Новое сообщение») */
  previews: boolean;
  /** Уведомления для личных диалогов */
  dm: boolean;
  /** Уведомления для групп */
  groups: boolean;
  /** Вибрация на мобильных устройствах */
  vibration: boolean;
  /** «Не беспокоить» до этого момента (ms epoch) или null */
  dndUntil: number | null;
}

/** Per-device, per-chat оверрайды (полный мьют — серверный, здесь его НЕТ). */
export interface PerChatNotificationSettings {
  /** null/отсутствие = наследовать глобальную настройку звука */
  sound?: boolean;
}

interface NotificationSettingsState {
  global: GlobalNotificationSettings;
  perChat: Record<string, PerChatNotificationSettings>;
  updateGlobal: (partial: Partial<GlobalNotificationSettings>) => void;
  setPerChat: (chatId: string, partial: PerChatNotificationSettings) => void;
  clearPerChat: (chatId: string) => void;
  /** Синхронизация зеркальных полей из UserSettings (вызывается SettingsDialog) */
  syncFromUserSettings: (userSettings: { notifications: boolean; sound: boolean }) => void;
  /** Сброс к дефолтам (logout) */
  reset: () => void;
}

const DEFAULT_GLOBAL: GlobalNotificationSettings = {
  master: true,
  sound: true,
  soundName: 'classic',
  previews: true,
  dm: true,
  groups: true,
  vibration: true,
  dndUntil: null,
};

const STORAGE_KEY = 'zerochat-notification-settings';

export const useNotificationSettingsStore = create<NotificationSettingsState>()(
  persist(
    (set) => ({
      global: { ...DEFAULT_GLOBAL },
      perChat: {},

      updateGlobal: (partial) =>
        set((state) => ({ global: { ...state.global, ...partial } })),

      setPerChat: (chatId, partial) =>
        set((state) => ({
          perChat: { ...state.perChat, [chatId]: { ...state.perChat[chatId], ...partial } },
        })),

      clearPerChat: (chatId) =>
        set((state) => {
          if (!(chatId in state.perChat)) return state;
          const perChat = { ...state.perChat };
          delete perChat[chatId];
          return { perChat };
        }),

      syncFromUserSettings: ({ notifications, sound }) =>
        set((state) => ({
          global: { ...state.global, master: notifications, sound },
        })),

      reset: () => set({ global: { ...DEFAULT_GLOBAL }, perChat: {} }),
    }),
    {
      name: STORAGE_KEY,
      version: 2,
      storage: createJSONStorage(() => localStorage),
      // v1 (плоская схема {enabled, sound, showPreviews}) → v2 (nested).
      migrate: (persisted, version) => {
        const legacy = persisted as Partial<{
          enabled: boolean;
          sound: boolean;
          showPreviews: boolean;
        }> | undefined;
        if (version < 2 && legacy) {
          return {
            global: {
              ...DEFAULT_GLOBAL,
              master: legacy.enabled ?? DEFAULT_GLOBAL.master,
              sound: legacy.sound ?? DEFAULT_GLOBAL.sound,
              previews: legacy.showPreviews ?? DEFAULT_GLOBAL.previews,
            },
            perChat: {},
          } as NotificationSettingsState;
        }
        return persisted as NotificationSettingsState;
      },
    }
  )
);

/**
 * Императивный доступ для не-React кода (сервис уведомлений читает настройки
 * в момент прихода WS-сообщения, вне React-дерева).
 */
export function getNotificationSettings(): {
  global: GlobalNotificationSettings;
  perChat: Record<string, PerChatNotificationSettings>;
} {
  const { global, perChat } = useNotificationSettingsStore.getState();
  return { global, perChat };
}

/** Дефолтная мелодия (для API, которым имя не важно). */
export const DEFAULT_NOTIFICATION_SOUND: NotificationSoundName =
  (Object.keys(NOTIFICATION_SOUNDS)[0] as NotificationSoundName) ?? 'classic';
