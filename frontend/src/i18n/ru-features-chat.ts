/**
 * Словарь чат-поверхностей (батч 7, план 005 E3 — RULES.md §6.4, §1.11).
 *
 * Чат-роут ленив: beforeLoad регистрирует словарь до module-scope,
 * t() в компонентах этой области безопасен. Ключи уникальны между
 * всеми чанками (проверяется тестом словаря).
 */

export const ruFeaturesChat = {
  // ==================== Шапка чата: индикаторы ====================
  // «печатает» без точек — анимированные точки рендерит TypingIndicator
  'chat.typing': 'печатает',
  'chat.archived': '(архивирован)',
  'chat.clearFailed': 'Не удалось очистить чат',
  'chat.pinFailed': 'Не удалось закрепить чат',

  // ==================== Шапка чата: меню действий ====================
  'chat.menu.mute': 'Замутить',
  'chat.menu.unmute': 'Размутить',
  'chat.menu.pinChat': 'Закрепить',
  'chat.menu.unpinChat': 'Открепить',
  'chat.menu.archive': 'Архивировать',
  'chat.menu.unarchive': 'Разархивировать',
  'chat.menu.clearHistory': 'Очистить историю',
  'chat.menu.export': 'Экспортировать чат',
  'chat.menu.delete': 'Удалить чат',
  'chat.menu.info': 'Информация',
  'chat.menu.infoChat': 'Информация о чате',
  'chat.favorites.subtitle': 'Сохраненные сообщения',
  'chat.system.subtitle': 'Системные уведомления',

  // ==================== Экспорт чата (клиентский, #62) ====================
  'chat.export.failed': 'Не удалось экспортировать чат',
  'chat.export.skippedMedia': 'Экспорт завершён, но {count} вложений пропущено (недоступно на этом устройстве)',
  // Строки автономного HTML-просмотрщика (index.html в архиве): собираются
  // в словарь при экспорте и вшиваются в сгенерированную страницу.
  'chat.export.viewer.search': 'Поиск по сообщениям…',
  'chat.export.viewer.messages': 'сообщ.',
  'chat.export.viewer.attachments': 'вложений',
  'chat.export.viewer.skipped': 'пропущено',
  'chat.export.viewer.edited': 'изменено',
  'chat.export.viewer.replyTo': 'в ответ на',
  'chat.export.viewer.missing': 'вложение недоступно',
  'chat.export.viewer.file': 'файл',
  'chat.export.viewer.generated': 'Сгенерировано',

  // ==================== Вход по инвайт-ссылке (#63) ====================
  'chat.invite.title': 'Приглашение в группу',
  'chat.invite.description': 'Вы приглашены в группу по ссылке.',
  'chat.invite.join': 'Присоединиться',
  'chat.invite.joining': 'Подключаемся…',
  'chat.invite.openChat': 'Открыть чат',
  'chat.invite.home': 'На главную',
  'chat.invite.joined': 'Вы присоединились к группе «{name}»',
  'chat.invite.alreadyMember': 'Вы уже участник группы «{name}»',
  'chat.invite.approvalDesc': 'Заявка на вступление в группу «{name}» отправлена и ждёт одобрения администратора',
  'chat.invite.approvalPending': 'Заявка на вступление уже отправлена и ждёт одобрения администратора',
  'chat.invite.invalid': 'Ссылка недействительна или группа не найдена',
  'chat.invite.expired': 'Срок действия ссылки истёк',
  'chat.invite.failed': 'Не удалось присоединиться к группе',
  'dialogs.groupInfo.copyLinkFailed': 'Не удалось скопировать ссылку',

  // ==================== Подтверждение очистки истории ====================
  'dialogs.clearHistory.title': 'Очистить историю?',
  'dialogs.clearHistory.description':
    'Очистить всю историю чата? Это действие необратимо.',

  // ==================== Бабл сообщения ====================
  'message.forwardedFrom': 'Переслано от',
  'message.emptyPlaceholder': '(пустое сообщение)',
  'message.systemPlaceholder': '(системное уведомление)',
  'message.deleteTitle': 'Удалить сообщение?',
  'message.deleteForEveryone': 'Удалить для всех',
  // Модерация (итерация #56): заголовок подтверждения при удалении ЧУЖОГО
  // сообщения модератором/админом/владельцем (режим всегда «для всех»).
  'message.deleteModerationTitle': 'Удалить сообщение участника?',
  'message.edited': '(изменено)',
  'message.attachmentType': '[Вложение: {type}]',
  'message.moreReactions': 'Ещё реакции',

  // ==================== Контекстное меню сообщения ====================
  'message.action.reply': 'Ответить',
  'message.action.forward': 'Переслать',
  'message.action.copy': 'Копировать',
  'message.action.pin': 'Закрепить',
  'message.action.unpin': 'Открепить',
  'message.action.edit': 'Редактировать',

  // ==================== Реакции ====================
  'reactions.title': 'Реакции',
  'reactions.add': 'Добавить реакцию',
  'reactions.remove': 'Убрать реакцию',
  'reactions.empty': 'Нет реакций',

  // ==================== Лента сообщений ====================
  'messages.loadError': 'Ошибка загрузки',
  'messages.selectChat': 'Выберите чат',
  'messages.selectChatHint': 'Выберите чат из списка слева или создайте новый',
  'messages.chatNotFound': 'Чат не найден',
  'messages.chatNotFoundHint': 'Выберите другой чат из списка',
  'messages.startOfHistory': 'Начало переписки',

  // ==================== A11y: профиль ====================
  'access.openProfile': 'Открыть профиль {name}',

  // ==================== Уведомления чата (секция в инфо о чате) ====================
  'chatNotifications.enabled': 'Уведомления включены',
  'chatNotifications.disabled': 'Уведомления отключены',
  'chatNotifications.mutedForever': 'Чат замучен навсегда',
  'chatNotifications.remaining': 'Ещё {time}',
  'chatNotifications.withSound': 'Со звуком при новых сообщениях',
  'chatNotifications.noSound': 'Без звука',
  'chatNotifications.enable': 'Включить',
  'chatNotifications.soundTitle': 'Звук в этом чате',
  'chatNotifications.soundInherit': 'Как в общих настройках',
  'chatNotifications.soundAlways': 'Всегда со звуком',
  'chatNotifications.soundNever': 'Всегда без звука',
  'chatNotifications.soundOn': 'Звук',

  // ==================== Группа: роли и участники ====================
  'group.role.owner': 'Владелец',
  'group.role.admin': 'Админ',
  'group.role.moderator': 'Модератор',
  'group.role.member': 'Участник',
  'group.member.makeAdmin': 'Назначить админом',
  'group.member.makeModerator': 'Назначить модератором',
  'group.member.demote': 'Понизить до участника',
  'group.member.remove': 'Удалить из группы',
  // GV2 private groups (feature 2026-12-23)
  'group.member.ban': 'Забанить',
  'group.member.you': 'Это вы',

  // ==================== Опции мьюта (общие для DND и per-chat) ====================
  'mute.option.off': 'Выкл',
  'mute.option.hour': '1 час',
  'mute.option.hours8': '8 часов',
  'mute.option.days2': '2 дня',
  'mute.option.forever': 'Навсегда',
  'mute.option.morning': 'До утра',
} as const;

export type FeaturesChatDictionary = typeof ruFeaturesChat;
