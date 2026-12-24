/**
 * Типы сервиса уведомлений.
 *
 * Сервис отвечает за desktop-уведомления о новых входящих сообщениях
 * (Web Notifications API) и звук уведомления (Web Audio API, без внешних
 * ассетов). Мьют-фильтрация — на стороне вызывающего контекста: хук
 * useChatWebSocket передаёт mute-статус чата вместе с остальными данными.
 */

/** Состояние разрешения браузера (в т.ч. «не поддерживается»). */
export type NotificationPermissionState =
  | 'granted'
  | 'denied'
  | 'default'
  | 'unsupported';

/** Данные о входящем сообщении для решения «показывать ли уведомление». */
export interface IncomingMessageNotification {
  chatId: string;
  /** Отображаемое имя чата (для приватных — имя собеседника). */
  chatName: string;
  /** Имя отправителя (для групп показывается в заголовке). */
  senderName?: string;
  isGroupChat: boolean;
  /** Сообщение, доставленное самому себе с другого устройства — не оповещаем. */
  isSelfDelivery: boolean;
  /** Открыт ли этот чат сейчас в приложении. */
  isChatActive: boolean;
  /** Расшифрованный текст (для TEXT-сообщений; для вложений — JSON, не показывать). */
  content?: string;
  messageType: 'TEXT' | 'IMAGE' | 'FILE' | 'AUDIO' | 'VIDEO' | 'SYSTEM';
  /** Пер-юзерный мьют чата (серверно-персистентный). */
  isMuted: boolean;
  /** Миллисекунды окончания мьюта; null/undefined при «навсегда». */
  mutedUntil?: number | string | Date | null;
  timestamp?: number;
}

/** Внутреннее состояние агрегированного уведомления по чату. */
export interface ActiveChatNotification {
  notification: Notification;
  /** Сколько сообщений агрегировано в это уведомление. */
  count: number;
  /** Таймер гарантированного закрытия (страховка от платформ без авто-скрытия). */
  closeTimer: ReturnType<typeof setTimeout>;
}
