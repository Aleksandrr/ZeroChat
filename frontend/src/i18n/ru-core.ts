/**
 * Словарь ZeroChat — ЯДРО: ключи eager-графа (main/contexts/lib/services/hooks).
 *
 * Кириллические строки UI — только в src/i18n/ (RULES.md §6.4, план 004).
 * Сплит-итерация бюджета §10.2: core грузится в initial-чанке,
 * features — лениво из чанков роутов (register-features.ts).
 */

export const ruCore = {

  // ==================== Общие ====================
  'common.cancel': 'Отмена',
  'common.clear': 'Очистить',
  'common.delete': 'Удалить',
  'common.save': 'Сохранить',

  // ==================== Валидация форм (zod-сообщения) ====================
  'validation.username.required': 'Имя пользователя обязательно',
  'validation.password.required': 'Пароль обязателен',
  'validation.password.min': 'Пароль должен быть не менее 8 символов',
  'validation.password.max': 'Пароль должен быть менее 128 символов',
  'validation.password.uppercase':
    'Пароль должен содержать хотя бы одну заглавную букву (A-Z)',
  'validation.password.lowercase':
    'Пароль должен содержать хотя бы одну строчную букву (a-z)',
  'validation.password.digit': 'Пароль должен содержать хотя бы одну цифру (0-9)',
  'validation.password.special':
    'Пароль должен содержать хотя бы один спецсимвол (!@#$%^&*)',
  'validation.username.length': 'Имя пользователя должно быть от 3 до 30 символов',
  'validation.username.charset':
    'Имя пользователя может содержать только буквы, цифры и подчёркивания',
  'validation.displayName.max': 'Отображаемое имя должно быть не более 50 символов',
  'validation.inviteCode.max': 'Инвайт-код слишком длинный',
  'validation.passwordsMismatch': 'Пароли не совпадают',
  'validation.message.empty': 'Сообщение не может быть пустым',
  'validation.message.tooLong': 'Сообщение слишком длинное',
  'validation.chat.invalidUserId': 'Некорректный идентификатор пользователя',
  'validation.search.min': 'Введите минимум 2 символа для поиска',
  'validation.search.max': 'Слишком длинный запрос',
  'validation.passwordRule.minLength': 'Минимум 8 символов',
  'validation.passwordRule.maxLength': 'Максимум 128 символов',
  'validation.passwordRule.uppercase': 'Заглавная буква (A-Z)',
  'validation.passwordRule.lowercase': 'Строчная буква (a-z)',
  'validation.passwordRule.digit': 'Цифра (0-9)',
  'validation.passwordRule.special': 'Спецсимвол (!@#$%)',

  // ==================== Присутствие и статусы ====================
  'presence.online': 'онлайн',
  'presence.offline': 'офлайн',
  'presence.unknown': 'неизвестно',
  'presence.lastSeenJustNow': 'был(а) в сети только что',
  'presence.lastSeenMinutesAgo': 'был(а) в сети {count} мин. назад',
  'presence.lastSeenTodayAt': 'был(а) в сети в {time}',
  'presence.lastSeenDaysAgo': 'был(а) в сети {count} дн. назад',
  'presence.lastSeenAt': 'был(а) в сети {date}',

  // ==================== Верификация (дата события) ====================
  'verified.today': 'сегодня',
  'verified.daysAgo': '{count} дн. назад',
  'verified.weeksAgo': '{count} нед. назад',

  // ==================== Разделители дат ====================
  'date.today': 'Сегодня',
  'date.yesterday': 'Вчера',

  // ==================== Чат: шапка ====================
  'chat.mutedUntil': 'Заглушен до {time}',
  'chat.muted': 'Заглушен',

  // ==================== Чат: фолбэк имени группы (eager: group-message-handler) ====================
  'chatList.groupFallback': 'Групповой чат',

  // ==================== Участники: счётчик (eager: GroupCallOverlay; фичи: GroupChatInfo/ForwardDialog) ====================
  'dialogs.membersCount': {
    one: '{count} участник',
    few: '{count} участника',
    many: '{count} участников',
  },

  // ==================== Ошибки API (auth/service-слой) ====================
  'errors.sessionExpired': 'Сессия истекла. Войдите снова.',
  'errors.network': 'Ошибка сети. Проверьте соединение.',
  'errors.unknown': 'Произошла ошибка',
  'errors.badRequest': 'Неверный запрос. Проверьте ввод.',
  'errors.unauthorized': 'Неверные учётные данные. Попробуйте снова.',
  'errors.forbidden': 'Доступ запрещён.',
  'errors.notFound': 'Ресурс не найден.',
  'errors.conflict': 'Пользователь уже существует.',
  'errors.validation': 'Ошибка валидации.',
  'errors.rateLimit': 'Слишком много запросов. Попробуйте позже.',
  'errors.internal': 'Ошибка сервера. Попробуйте позже.',
  'errors.inviteRequired':
    'Регистрация только по приглашению: требуется действительный инвайт-код',

  // ==================== Общие (батч 4: контакты/синк) ====================
  'common.loading': 'Загрузка...',
  'common.saving': 'Сохранение...',
  'common.close': 'Закрыть',
  'common.selectOption': 'Выберите вариант',
  'sidebar.toggle': 'Показать/скрыть панель',
  // 'common.error' перенесён из фич (батч 6): нужен eager-графу
  // (GroupCallContext/useGroupParticipants) — заголовок тостов об ошибке.
  'common.error': 'Ошибка',

  // ==================== Звонки: экраны (батч 6, план 005 E2 — eager: CallOverlay/GroupCallOverlay) ====================
  'call.video': '📹 Видеозвонок',
  'call.audio': '📞 Звонок',
  'call.incoming': 'Входящий звонок...',
  'call.connecting': 'Соединение...',
  'call.connectingToGroup': 'Подключение к звонку...',
  'call.decline': 'Отклонить',
  'call.accept': 'Принять',
  'call.join': 'Присоединиться',
  'call.you': 'Вы',
  'call.calling': '{name} звонит',
  'call.alreadyInCall': ' · уже в звонке: {names}',
  'call.title.call': 'Звонок',
  'call.title.group': 'Групповой звонок',
  'call.micOn': 'Включить микрофон',
  'call.micOff': 'Выключить микрофон',
  'call.cameraOn': 'Включить камеру',
  'call.cameraOff': 'Выключить камеру',
  'call.flipCamera': 'Сменить камеру',
  'call.end': 'Завершить звонок',
  'call.leave': 'Выйти из звонка',
  'call.endForAll': 'Завершить звонок для всех',
  'call.host': 'организатор',
  'call.captionsUnavailable': 'Субтитры недоступны',
  'call.e2eeTitle':
    'Медиа зашифровано end-to-end (insertable streams / SFrame); сервер видит только шифрованные кадры',
  'call.noE2ee': 'без E2EE',
  'call.noE2eeTitle': 'Браузер не поддерживает insertable streams — медиа идёт без E2EE',
  'call.noE2eeP2PTitle':
    'Медиа звонка идёт без сквозного шифрования: ключ E2EE не доставлен или браузер без поддержки insertable streams. Сигналинг и чаты зашифрованы и со звонком не связаны.',
  'call.keyPreview': '🔒 Звонок',
  'call.participantsNone': 'никого',

  // ==================== Звонки: статусы и ошибки (тосты, батч 6) ====================
  'call.rejected': 'Звонок отклонён',
  'call.busy': 'Собеседник занят',
  'call.errorTitle': 'Ошибка звонка',
  'call.micDenied': 'Доступ к микрофону/камере запрещён',
  'call.devicesNotFound': 'Микрофон/камера не найдены',
  'call.startFailed': 'Не удалось начать звонок',
  'call.acceptFailed': 'Не удалось принять звонок',
  'call.joinFailed': 'Не удалось присоединиться',
  'call.disconnected': 'Звонок прерван',
  'call.disconnectReason': 'Соединение потеряно ({reason})',
  'call.e2eeUnsupported': 'E2EE недоступен в этом браузере',
  'call.e2eeUnsupportedHint':
    'Медиа пойдёт без сквозного шифрования (поддержка insertable streams отсутствует)',
  'call.decryptError': 'Ошибка расшифровки медиа',
  'call.decryptParticipantError': 'Не удалось расшифровать потоки участника ({error})',
  'call.alreadyInCallError': 'Уже в звонке',
  'call.finishCurrentFirst': 'Сначала завершите текущий звонок',
  'call.keyDecryptFailed': 'Не удалось расшифровать ключ звонка',
  'call.keyNotDelivered': 'Ключ E2EE не был доставлен — отклоните и попросите перезвонить',
  'call.declinedBy': '{name} отклонил приглашение',
  'call.ended': 'Звонок завершён',

  // ==================== Звонки: токен (сервисы, батч 6) ====================
  'call.token.failed': 'Не удалось получить токен звонка',
  'call.token.failedStatus': 'Не удалось получить токен звонка ({status})',
  'call.token.invalidResponse': 'Некорректный ответ токена звонка',
  'call.token.notConfigured': 'LiveKit не настроен на сервере',
  'call.token.forbidden': 'Нет доступа к звонку',

  // ==================== WS-переподключение (батч 6) ====================
  'ws.reconnecting': 'Переподключение...',
  'ws.reconnectAttempt': 'Попытка {number}',
  'ws.reconnected': 'Подключение восстановлено',

  // ==================== Уведомления (батч 6: превью, тест, мелодии) ====================
  'notifications.newMessage': 'Новое сообщение',
  'notifications.preview.photo': '📷 Фото',
  'notifications.preview.video': '🎥 Видео',
  'notifications.preview.audio': '🎧 Аудиосообщение',
  'notifications.preview.file': '📎 Файл',
  'notifications.preview.system': 'Системное сообщение',
  'notifications.test': 'Тестовое уведомление — всё работает',
  'notifications.sound.classic': 'Классика',
  'notifications.sound.soft': 'Мягкий',
  'notifications.sound.rising': 'Нарастающий',

  // ==================== Отложенные сообщения (директива 2026-09-21) ====================
  'scheduled.title': 'Отправить позже',
  'scheduled.description': 'Сообщение будет зашифровано сейчас и отправлено в выбранное время',
  'scheduled.datetimeLabel': 'Дата и время отправки',
  'scheduled.inOneHour': 'Через час',
  'scheduled.inThreeHours': 'Через 3 часа',
  'scheduled.tomorrowMorning': 'Завтра в 9:00',
  'scheduled.custom': 'Своё время',
  'scheduled.confirm': 'Запланировать',
  'scheduled.scheduledAt': 'Запланировано на {time}',
  'scheduled.scheduledToast': 'Сообщение запланировано на {time}',
  'scheduled.cancelAction': 'Отменить отправку',
  'scheduled.cancelled': 'Отправка отменена',
  'scheduled.scheduleFailed': 'Не удалось запланировать сообщение',
  'scheduled.cancelFailed': 'Не удалось отменить отправку',
  'scheduled.listFailed': 'Не удалось загрузить отложенные сообщения',
  'scheduled.tooSoon': 'Время отправки должно быть в будущем',
  'scheduled.tooFar': 'Максимум — 30 дней вперёд',
  'scheduled.invalidTime': 'Выберите время отправки',
  'scheduled.busUnavailable': 'Соединение недоступно',
  'scheduled.notAuthenticated': 'Требуется вход',
  'scheduled.virtualChatUnsupported': 'Сначала отправьте первое сообщение в чат',
  'scheduled.recipientNotFound': 'Получатель не найден',
  'scheduled.recipientNoDevices': 'У получателя нет зарегистрированных устройств',
  'scheduled.favoritesUnsupported': 'В избраном отложенные сообщения недоступны',

  // ==================== Операции с сообщениями (батч 6: hooks/chat — eager) ====================
  'messages.sendFailed': 'Не удалось отправить сообщение',
  'messages.sendFailedHint': 'Проверьте подключение',
  'messages.leaveChatFailed': 'Не удалось покинуть чат',
  'messages.deleteFailed': 'Не удалось удалить сообщение',
  'messages.editFailed': 'Не удалось редактировать сообщение',
  'messages.pinFailed': 'Не удалось закрепить сообщение',
  'messages.unpinFailed': 'Не удалось открепить сообщение',
  'messages.reactFailed': 'Не удалось поставить реакцию',
  'messages.copyNothing': 'Нечего копировать',
  'messages.copied': 'Скопировано',
  'messages.copyFailed': 'Не удалось скопировать',
  'messages.decryptFailed': '[Ошибка дешифрования: сообщение от {sender}]',
  'messages.favoritesDecryptFailed': '[Ошибка дешифрования: сообщение из избранного]',
  'messages.emptyContent': '[Пустое сообщение]',
  'messages.system.unnamed': 'Без названия',
  'messages.system.groupCreated': 'Группа «{name}» создана',
  'messages.system.joined': '{name} присоединился к группе',
  // ==================== GV2 private groups (feature 2026-12-23) ====================
  'messages.system.invited': '{name} приглашён в группу',
  'messages.system.left': '{name} покинул группу',
  'messages.system.removed': '{name} исключён из группы',
  'messages.system.banned': '{name} забанен в группе',
  'messages.system.unbanned': 'Участник разбанен',
  'messages.system.mediaRefusedTitle': 'Вложение не сохранено у получателя',
  'messages.system.mediaRefusedBody':
    '{who} не сможет принять вложение: хранилище его устройства заполнено. Оно останется доступно на сервере как транзит до истечения срока.',
  'messages.system.mediaRefusedBodyWithFile':
    '{who} не сможет принять вложение «{file}»: хранилище его устройства заполнено. Оно останется доступно на сервере как транзит до истечения срока.',
  'messages.system.recipient': 'Получатель',

  // ==================== Ошибки API-фолбэков сервисов (батч 6) ====================
  'errors.api.retryAfter': '{message} Повторите через {seconds} сек.',
  'errors.contacts.exists': 'Контакт уже существует',

  // ==================== 404 (батч 7: notFound рендерится без beforeLoad роутов — только ядро) ====================
  'notFound.title': 'Страница не найдена',
  'notFound.description': 'Запрашиваемая страница не существует или была перемещена.',
  'notFound.back': 'Вернуться на главную',
} as const;

export type CoreDictionary = typeof ruCore;
