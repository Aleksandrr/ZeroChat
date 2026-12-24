// frontend/eslint-i18n-allowlist.js
//
// РЕТЕНШН-ЛИСТ i18n-миграции (план 004, RULES.md §6.4): файлы, где
// кириллические строки UI ещё НЕ перенесены в словарь src/i18n.
// Для них правило local/no-cyrillic-outside-dictionary выключено.
//
// ПОЛИТИКА (обратный ракет):
//  - список только СОКРАЩАЕТСЯ — при каждой миграции файл удаляется;
//  - НОВЫЙ файл со строками вне словаря падает линтом сразу;
//  - добавление строки сюда = осознанное решение, фиксируемое в worklog.
//
// Батч 1 (2026-09-19, итерация #37): auth-экран + настройки + хранилище
// перенесены и из списка удалены. Остальные батчи: чаты → контакты →
// синхронизация → сервисы/тосты.
//
// Батч 3a (2026-09-19, итерация #40): весь сайдбар (UserMenu, ProfileModal,
// ChatList, FolderRail, FolderContextMenu, MobileFolderTabs, Sidebar)
// перенесён и из списка удалён.
//
// Батч 4 (2026-09-20, итерация #43): контакты (7 компонентов) и синк
// (SyncInviteHandler) перенесены; SyncProgress/SyncInviteDialog были
// англоязычными и русифицированы через словарь. Англ. строки примитивов
// (dialog/sheet Close, sidebar toggle, select placeholder) — в словаре.
//
// Батч 5 (2026-09-21, итерация #50, план 005 E1): вложения целиком —
// Attachment* ×6, FileSend* ×3, file-send-modes, DragDropOverlay,
// GalleryViewer, рекордеры ×2, upload-хуки ×3, media-resolver.
// formatBytes → Intl (КБ/МБ, ru-RU).
//
// Батч 6 (2026-09-21, итерация #51, план 005 E2): чат-хуки/сервисы +
// GroupCall + CallContext — hooks/chat ×6, use-chat-mute, useGroupParticipants,
// useMessageActions, сервисы (calls/contacts/devices/user/notifications ×2),
// контексты звонков ×3, lib (livekit ×2, websocket/reconnect); allowlist
// 60 → 35. Мёртвый код удалён без миграции: services/favorites.ts,
// services/sync/ (0 импортёров). Ключи eager-графа — в ru-core
// (call.*/ws.*/notifications.*/messages.*), перенесены из фич:
// common.error, chatList.groupFallback, dialogs.membersCount.
//
// НЕ ВЫКЛЮЧАТЬ правило для новых экранов — новые строки только через t().

export const i18nMigrationAllowlist = [
  'src/components/chat/ChatHeader.tsx',
  'src/components/chat/ChatHeaderSpecial.tsx',
  'src/components/chat/ChatListPage.tsx',
  'src/components/chat/ChatMessages.tsx',
  'src/components/chat/ChatNotificationSettings.tsx',
  'src/components/chat/GroupMemberItem.tsx',
  'src/components/chat/MessageBubble.tsx',
  'src/components/chat/MessageBubbleActions.tsx',
  'src/components/chat/MessageBubbleSystem.tsx',
  'src/components/chat/ReactionPicker.tsx',
  'src/components/chat/chat-header-parts.tsx',
  'src/components/mobile/MobileNavigation.tsx',
  'src/components/settings/FolderManagementDialog.tsx',
  'src/components/settings/NotificationsSettingsPanel.tsx',
  'src/components/settings/SafetyNumberDialog.tsx',
  'src/components/settings/SafetyNumbersPanel.tsx',
  'src/components/sidebar/__tests__/MobileFolderTabs.test.tsx',
  // План 005 D1: тест FormField — русские ожидания легитимны в тестах
  'src/components/ui/__tests__/form-field.test.tsx',
  'src/components/ui/offline-indicator.tsx',
  'src/hooks/use-theme.ts',
  'src/lib/__tests__/buffer-utils.test.ts',
  'src/lib/__tests__/group-call-utils.test.ts',
  'src/lib/__tests__/media-waveform.test.ts',
  'src/lib/__tests__/signal-core-pqxdh.test.ts',
  'src/lib/datetime/__tests__/datetime.test.ts',
  'src/components/chat/__tests__/selection-quote.test.ts',
  'src/components/contacts/__tests__/ContactItem.a11y.test.tsx',
  'src/lib/signal/storage/__tests__/db-clear.test.ts',
  'src/lib/media/__tests__/device-storage.test.ts',
  'src/lib/media/device-storage.ts',
  'src/lib/webrtc/__tests__/CallManager.test.ts',
  'src/routes/__root.tsx',
  'src/routes/chat.$chatId.tsx',
  'src/routes/index.tsx',
  'src/services/notifications/__tests__/notifications.test.ts',
];
