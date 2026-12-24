/**
 * Сервис уведомлений (feature: notifications/mutes).
 *
 * Публичное API:
 *  - notifyForIncomingMessage() — показать уведомление о новом сообщении
 *    (гейтится настройками/DND/мьютами/разрешением/дедупом);
 *  - showTestNotification() — тестовое уведомление из настроек;
 *  - isChatMuted() / isChatEffectivelyMuted() / getLocalChatMuteState() —
 *    мьют-состояние чата;
 *  - requestNotificationPermission() / getNotificationPermission() —
 *    работа с разрешением (запрос — только из клика по тумблеру);
 *  - NOTIFICATION_SOUNDS / playNotificationSound() / unlockNotificationSound() —
 *    звук и мелодии.
 */

export {
  getLocalChatMuteState,
  type IncomingMessageNotificationParams,
  isChatEffectivelyMuted,
  isChatMuted,
  type MuteStateSnapshot,
  NOTIFICATION_OPEN_CHAT_EVENT,
  notifyForIncomingMessage,
  type PermissionState,
  showTestNotification,
} from './notifications';
export {
  getNotificationPermission,
  isNotificationSupported,
  type NotificationPermissionState,
  requestNotificationPermission,
} from './permission';
export {
  NOTIFICATION_SOUNDS,
  type NotificationSoundName,
  playNotificationSound,
  resetNotificationSoundContext,
  unlockNotificationSound,
} from './sound';
