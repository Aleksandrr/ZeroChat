/**
 * Ядро сервиса уведомлений (feature: notifications/mutes).
 *
 * Единственная точка входа для нового входящего сообщения —
 * notifyForIncomingMessage(). Решение «показывать или нет» принимается по
 * каскаду:
 *   1. master-тумблер global.master (notification-settings-store);
 *   2. «Не беспокоить» (global.dndUntil > now);
 *   3. канал: global.dm / global.groups по типу чата;
 *   4. ПЕРСОНАЛЬНЫЙ мьют чата (per-user, IndexedDB-метаданные чата +
 *      серверный чат-объект; мьют навсегда = mutedUntil null,
 *      мьют до времени = mutedUntil > now);
 *   5. разрешение Notification API (запрашивается только по жесту пользователя);
 *   6. дедупликация: не чаще одного уведомления на чат за QUIET_PERIOD_MS
 *      (ливан сообщений из одного чата не должен заспамить системный трей).
 *
 * Клик по уведомлению фокусирует окно и диспатчит window-событие
 * NOTIFICATION_OPEN_CHAT_EVENT — роуты слушают его и открывают чат.
 *
 * Приватность E2EE: превью — расшифрованный локально открытый текст, он
 * покидает устройство только в системный трей этого же устройства (как в
 * Telegram). Тумблер global.previews отключает показ текста («Новое сообщение»).
 */

import { t } from '@/i18n';
import type { ChatMetadata } from '@/lib/messages/db';
import { getChatMetadata } from '@/lib/messages/db';
import { getNotificationSettings } from '@/stores/notification-settings-store';
import type { Chat } from '@/types';

import { getNotificationPermission, type NotificationPermissionState } from './permission';
import { type NotificationSoundName,playNotificationSound } from './sound';
/** Совместимый алиас (финальная генерация имён). */
export type PermissionState = NotificationPermissionState;

export const NOTIFICATION_OPEN_CHAT_EVENT = 'zerochat:notification-open-chat';

/** Дедупликация: минимум времени между уведомлениями одного чата. */
const QUIET_PERIOD_MS = 4000;

/** Максимальная длина превью сообщения. */
const PREVIEW_MAX_LENGTH = 80;

/** Живые ссылки на показанные Notification (защита от GC до close). */
const liveNotifications = new Set<Notification>();

/** chatId → timestamp последнего показанного уведомления. */
const lastShownAt = new Map<string, number>();

export interface MuteStateSnapshot {
  isMuted: boolean;
  mutedUntil: number | null;
}

/**
 * Активен ли мьют ПРЯМО СЕЙЧАС.
 *  - isMuted=false → нет;
 *  - mutedUntil=null → «навсегда» → да;
 *  - mutedUntil > now → ещё действует → да;
 *  - mutedUntil <= now → истёк → нет.
 */
export function isChatMuted(
  state: Pick<ChatMetadata, 'isMuted' | 'mutedUntil'> | null | undefined,
  now: number = Date.now()
): boolean {
  if (!state || !state.isMuted) return false;
  if (state.mutedUntil === null || state.mutedUntil === undefined) return true;
  return state.mutedUntil > now;
}

/**
 * Действующий мьют чата по объекту Chat из контекста (свежие флаги после
 * optimistic update / серверного echo). Используется UI (панель настроек,
 * списки замученных чатов).
 */
export function isChatEffectivelyMuted(chat: Chat | null | undefined, now: number = Date.now()): boolean {
  if (!chat) return false;
  if (chat.isSystem) return false;
  return isChatMuted(
    { isMuted: chat.isMuted ?? false, mutedUntil: normalizeMutedUntil(chat.mutedUntil) },
    now
  );
}

/** Chat.mutedUntil приходит как number | ISO-строка | null — нормализуем. */
function normalizeMutedUntil(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return value;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}

/**
 * Мьют-состояние чата из локальных IndexedDB-метаданных.
 * Возвращает null, если метаданных ещё нет (новый чат) — трактуется как «не мьют».
 * Ошибки чтения проглатываются: уведомление важнее отказа IndexedDB-контекста.
 */
export async function getLocalChatMuteState(chatId: string): Promise<MuteStateSnapshot | null> {
  try {
    const metadata = await getChatMetadata(chatId);
    if (!metadata) return null;
    return { isMuted: metadata.isMuted, mutedUntil: metadata.mutedUntil ?? null };
  } catch {
    return null;
  }
}

/** Человекочитаемое тело уведомления по типу сообщения. */
function buildBody(preview: string | undefined, messageType: string | undefined, showPreviews: boolean): string {
  if (!showPreviews) return t('notifications.newMessage');

  const text = preview?.trim();
  if (text) {
    return text.length > PREVIEW_MAX_LENGTH
      ? text.substring(0, PREVIEW_MAX_LENGTH) + '…'
      : text;
  }

  switch (messageType) {
    case 'IMAGE': return t('notifications.preview.photo');
    case 'VIDEO': return t('notifications.preview.video');
    case 'AUDIO': return t('notifications.preview.audio');
    case 'FILE': return t('notifications.preview.file');
    case 'SYSTEM': return t('notifications.preview.system');
    default: return t('notifications.newMessage');
  }
}

export interface IncomingMessageNotificationParams {
  chatId: string;
  /** Отображаемое имя отправителя (или название чата) для заголовка. */
  senderName: string;
  /** Расшифрованный текст (может быть пустым для вложений). */
  preview?: string | undefined;
  /** Тип сообщения ('TEXT' | 'IMAGE' | 'FILE' | 'AUDIO' | 'VIDEO' | 'SYSTEM'). */
  messageType?: string | undefined;
  /** Сейчас открыт этот чат (двойная страховка — вызов и так гейтится unread). */
  isInActiveChat?: boolean | undefined;
  /** Групповой это чат или личный диалог (гейтинг каналов dm/groups). */
  isGroupChat?: boolean | undefined;
}

/**
 * Показать уведомление о новом входящем сообщении.
 * Никогда не бросает исключений и не возвращает ошибок — уведомление
 * не должно ломать обработку самого сообщения.
 */
export async function notifyForIncomingMessage(params: IncomingMessageNotificationParams): Promise<void> {
  try {
    const { chatId, senderName, preview, messageType, isInActiveChat, isGroupChat } = params;

    // 1. Master-тумблер
    const { global, perChat } = getNotificationSettings();
    if (!global.master) return;

    // 2. «Не беспокоить»
    if (global.dndUntil !== null && global.dndUntil > Date.now()) return;

    // 3. Канал: личные / группы
    if (isGroupChat === true && !global.groups) return;
    if (isGroupChat === false && !global.dm) return;

    // 4. Активный чат (звук/уведомление не нужно — юзер уже читает)
    if (isInActiveChat) return;

    // 5. Персональный мьют чата
    const muteState = await getLocalChatMuteState(chatId);
    if (isChatMuted(muteState)) return;

    // 6. Разрешение браузера (без автозапроса — только granted)
    if (getNotificationPermission() !== 'granted') return;

    // 7. Дедупликация по чату
    const now = Date.now();
    const lastShown = lastShownAt.get(chatId) ?? 0;
    if (now - lastShown < QUIET_PERIOD_MS) return;
    lastShownAt.set(chatId, now);

    // 8. Показ
    const title = senderName || 'ZeroChat';
    const body = buildBody(preview, messageType, global.previews);

    const notification = new globalThis.Notification(title, {
      body,
      tag: `zerochat-chat-${chatId}`,
      icon: '/favicon.ico',
      // Свой звук играем отдельно (если включён) — просим ОС молчать
      silent: true,
    });

    liveNotifications.add(notification);
    notification.addEventListener('close', () => liveNotifications.delete(notification));

    notification.addEventListener('click', () => {
      try {
        window.focus();
      } catch {
        // window.focus может быть запрещён — навигация всё равно сработает
      }
      window.dispatchEvent(
        new CustomEvent(NOTIFICATION_OPEN_CHAT_EVENT, { detail: { chatId } })
      );
      notification.close();
      liveNotifications.delete(notification);
    });

    // 9. Звук (глобальная настройка + per-chat оверрайд «без звука»)
    const soundEnabled = global.sound && (perChat[chatId]?.sound ?? true);
    if (soundEnabled) {
      playNotificationSound(global.soundName);
    }

    // 10. Вибрация (мобильные)
    if (global.vibration && typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      try {
        navigator.vibrate([80, 40, 80]);
      } catch {
        // Вибрация — декоратор
      }
    }
  } catch {
    // Любой сбой Notification API (например, Android Chrome требует
    // ServiceWorkerRegistration.showNotification) — молча пропускаем
  }
}

/**
 * Тестовое уведомление из настроек (проверка мелодии/разрешения).
 * Не гейтится мьютами/дедупом — это явный пользовательский жест.
 */
export function showTestNotification(soundName?: NotificationSoundName): void {
  try {
    const { global } = getNotificationSettings();
    const title = 'ZeroChat';
    const body = t('notifications.test');
    const notification = new globalThis.Notification(title, {
      body,
      tag: 'zerochat-test-notification',
      icon: '/favicon.ico',
      silent: true,
    });
    notification.addEventListener('click', () => {
      try { window.focus(); } catch { /* ignore */ }
      notification.close();
    });
    playNotificationSound(soundName ?? global.soundName);
  } catch {
    // Тестовое уведомление не должно ломать настройки
  }
}

/** Тестовый хук: сбросить дедуп-состояние. */
export function __resetNotificationDedupForTests(): void {
  lastShownAt.clear();
  liveNotifications.forEach((n) => n.close());
  liveNotifications.clear();
}
