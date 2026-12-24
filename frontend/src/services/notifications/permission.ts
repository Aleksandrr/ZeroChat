/**
 * Web Notification API wrapper (feature: notifications/mutes).
 *
 * Изолирует все касания window.Notification в одном месте:
 *  - jsdom (тесты) не имеет Notification — feature detection обязателен;
 *  - запрос разрешения — только по явному жесту пользователя (тумблер в
 *    настройках), НЕ автоматически при приходе сообщения (браузеры блокируют
 *    программный request без жеста, а UX-тайминг был бы навязчивым).
 */

export type NotificationPermissionState = NotificationPermission | 'unsupported';

export function isNotificationSupported(): boolean {
  return typeof globalThis !== 'undefined' && typeof globalThis.Notification === 'function';
}

export function getNotificationPermission(): NotificationPermissionState {
  if (!isNotificationSupported()) return 'unsupported';
  return globalThis.Notification.permission;
}

/**
 * Запросить разрешение (вызывать ТОЛЬКО из обработчика клика по тумблеру).
 * Возвращает итоговое состояние разрешения.
 */
export async function requestNotificationPermission(): Promise<NotificationPermissionState> {
  if (!isNotificationSupported()) return 'unsupported';
  try {
    return await globalThis.Notification.requestPermission();
  } catch {
    // Некоторые окружения кидают вместо возврата 'denied'
    return getNotificationPermission();
  }
}
