/**
 * Словарь ZeroChat — ФИЧИ: экраны и диалоги ленивых роутов.
 *
 * Кириллические строки UI — только в src/i18n/ (RULES.md §6.4, план 004).
 * Сплит-итерация бюджета §10.2: core грузится в initial-чанке,
 * features — лениво из чанков роутов (register-features.ts).
 */

export const ruFeatures = {

  // ==================== Настройки: оболочка и навигация ====================
  'settings.title': 'Настройки',
  'settings.subtitle': 'Управление параметрами',
  'settings.nav.appearance': 'Внешний вид',
  'settings.nav.notifications': 'Уведомления',
  'settings.nav.storage': 'Хранилище',
  'settings.nav.privacy': 'Приватность',
  'settings.nav.account': 'Аккаунт',
  'settings.nav.security': 'Безопасность',
  'settings.nav.devices': 'Устройства',
  'settings.nav.folders': 'Папки',
  'settings.theme.light': 'Светлая',
  'settings.theme.lightDescription': 'Яркий режим',
  'settings.theme.dark': 'Тёмная',
  'settings.theme.darkDescription': 'Тёмный режим',
  'settings.theme.system': 'Системная',
  'settings.theme.systemDescription': 'Как в системе',

  // ==================== Настройки: внешний вид ====================
  'settings.appearance.title': 'Тема оформления',

  // ==================== Настройки: приватность ====================
  'settings.privacy.title': 'Конфиденциальность',
  'settings.privacy.onlineStatus': 'Статус в сети',
  'settings.privacy.onlineStatusDescription': 'Онлайн, «был(а) в сети» и «печатает…»',
  'settings.privacy.readReceipts': 'Отчёты о прочтении',
  'settings.privacy.readReceiptsDescription': 'Отправлять галочки о прочтении',
  'settings.privacy.updateFailed': 'Не удалось сохранить настройку — попробуйте ещё раз',

  // ==================== Политика конфиденциальности (P0-3) ====================
  'settings.privacy.policy.title': 'Политика конфиденциальности',
  'settings.privacy.policy.subtitle': 'Что сервер хранит, видит и удаляет',
  'settings.privacy.policy.open': 'Открыть',
  'settings.privacy.policy.dialogTitle': 'Как ZeroChat обращается с вашими данными',
  'settings.privacy.policy.dialogSubtitle':
    'Коротко и честно — без юридических формулировок. Основано на аудите приватности сервера.',
  'settings.privacy.policy.e2eTitle': 'Сообщения зашифрованы на устройствах',
  'settings.privacy.policy.e2eBody':
    'Личные чаты используют Signal Protocol (X3DH + Double Ratchet), группы — Sender Keys. Ключи генерируются на ваших устройствах и не покидают их. Сервер передаёт только шифротекст и не может прочитать содержимое переписки.',
  'settings.privacy.policy.transitTitle': 'Сервер — релей, а не архив',
  'settings.privacy.policy.transitBody':
    'После доставки сообщения каждому устройству оно удаляется с сервера. Медиа-файлы удаляются, когда все участники забрали копию (или по таймауту: 30 дней для отправленных, 24 часа для неотправленных). История переписки хранится только на ваших устройствах.',
  'settings.privacy.policy.profileTitle': 'Профиль и устройства',
  'settings.privacy.policy.profileBody':
    'Сервер хранит: имя пользователя, отображаемое имя, аватар (шифруется на сервере), список ваших устройств (имя, тип, время активности) и пароль в виде необратимого хеша (Argon2id). Отложенные сообщения хранятся как шифротекст до времени отправки.',
  'settings.privacy.policy.metadataTitle': 'Метаданные (честно)',
  'settings.privacy.policy.metadataBody':
    'Состав чатов, времена доставки и статусы прочтения технически видны серверу — это осознанный компромисс централизованного релея. Скрыть метаданные от сервера невозможно без полного отказа от него. Время последней активности и статус «в сети» раздаются другим только при включённой настройке «Статус в сети».',
  'settings.privacy.policy.callsTitle': 'Звонки',
  'settings.privacy.policy.callsBody':
    'Сигналинг (вызов, отбой) идёт через сервер. Медиа ВСЕХ звонков — личных (1:1) и групповых — зашифровано end-to-end (insertable streams / SFrame): ключ генерируется на устройстве инициатора и передаётся участникам через обычный зашифрованный канал чата — SFU видит только шифрованные кадры. Если браузер не поддерживает insertable streams или ключ не доставлен, звонок честно помечается значком «без E2EE». Ключи шифрования сообщений со звонками не связаны.',
  'settings.privacy.policy.controlsTitle': 'Ваши инструменты контроля',
  'settings.privacy.policy.controlsBody':
    'Скрыть статус и прочтения (эта вкладка), завершить любую сессию или все сразу (Безопасность), удалить устройство с его ключами (Устройства), очистить локальные хранилища (Хранилище) и удалить аккаунт со всеми данными с сервера (Аккаунт).',

  // ==================== Настройки: аккаунт ====================
  'settings.account.title': 'Аккаунт',
  'settings.account.yourProfile': 'Ваш профиль',
  'settings.account.change': 'Изменить',
  // Удаление аккаунта (privacy P0-1)
  'settings.account.deleteTitle': 'Удалить аккаунт',
  'settings.account.deleteDescription': 'Профиль, устройства, ключи и чаты будут удалены безвозвратно',
  'settings.account.deleteButton': 'Удалить',
  'settings.account.deleteConfirmTitle': 'Удалить аккаунт навсегда?',
  'settings.account.deleteConfirmDescription':
    'Сервер удалит ваш профиль, устройства, криптографические ключи, приватные чаты и медиа. ' +
    'Группы под вашим владением перейдут другим участникам. ' +
    'Действие необратимо. Локальные копии сообщений на этом устройстве можно заранее очистить в разделе «Хранилище».',
  'settings.account.deleteConfirmPassword': 'Подтвердите паролем',
  'settings.account.deleteConfirmButton': 'Удалить аккаунт',
  'settings.account.deleted': 'Аккаунт удалён',
  'settings.account.deleteFailed': 'Не удалось удалить аккаунт',

  // ==================== Настройки: хранилище (панель) ====================
  'storage.title': 'Хранилище устройства',
  'storage.description':
    'Устройство — единственное место, где хранятся вложения: сервер только транзично передаёт их. Настройте, сколько места отвести под склад.',
  'storage.ofLimit': 'из {limit}',
  'storage.unlimited': 'без ограничения',
  'storage.itemsInCache': {
    one: 'Вложение в кэше: {count}.',
    few: 'Вложения в кэше: {count}.',
    many: 'Вложений в кэше: {count}.',
  },
  'storage.pressure.full':
    'Хранилище заполнено — новые вложения не сохраняются, отправители получают уведомление.',
  'storage.pressure.warning':
    'Место заканчивается — при заполнении новые вложения перестанут сохраняться.',
  'storage.pressure.ok': 'Места достаточно.',
  'storage.pressure.unlimitedOk': 'Режим без ограничения: потолок задаёт браузер.',
  'storage.pressure.browserDenied':
    'Браузер отказал в записи: освободите место или уменьшите другие данные сайта.',
  'storage.limitLabel': 'Лимит хранилища',
  'storage.limitAriaLabel': 'Лимит хранилища вложений',
  'storage.sliderHint':
    'Шаг растёт постепенно: 1 → 2 → 3 → 5 → 8 → 12 → 16 → 24 → 32 → 48 → 64 → 96 → 128 → 192 → 256 → 384 → 512 ГБ → 1 ТБ → 2 ТБ → ∞.',
  'storage.browserData.title': 'Данные браузера',
  'storage.browserData.quota': 'Браузер готов выделить до {quota} (занято сайтом {usage}).',
  'storage.browserData.persisted': 'Хранилище защищено от автоочистки.',
  'storage.browserData.notPersisted':
    'Хранилище может быть сжато браузером при нехватке места на диске.',
  'storage.browserData.unavailable': 'Оценка недоступна в этом браузере.',

  // ==================== Настройки: кеш аватарок (директива 2026-09-22) ====================
  // Отдельный от медиа-хранилища эфемерный кеш: аватарки пользователей и
  // групп для мгновенного отображения; восстанавливается автоматически.
  'storage.avatarCache.title': 'Кеш аватарок',
  'storage.avatarCache.description':
    'Аватарки пользователей и групп для мгновенного отображения. Автоматически восстанавливается из ответов сервера — отдельно от хранилища вложений.',
  'storage.avatarCache.empty': 'Кеш пуст',
  'storage.avatarCache.items': {
    one: '{count} аватарка',
    few: '{count} аватарки',
    many: '{count} аватарок',
  },
  'storage.avatarCache.cleared': 'Кеш аватарок очищен',
  'storage.avatarCache.clearFailed': 'Не удалось очистить кеш аватарок',
  'storage.clear.title': 'Очистить хранилище',
  'storage.clear.description':
    'Удалить все сохранённые вложения с этого устройства. Вложения, ещё доступные на сервере, можно будет открыть заново.',
  'storage.clear.confirmTitle': 'Очистить хранилище вложений?',
  'storage.clear.confirmDescription':
    'Все сохранённые на этом устройстве вложения будут удалены безвозвратно. Вложения, которые сервер ещё ретранслирует, можно скачать заново.',
  'storage.clear.success': 'Хранилище очищено',
  'storage.clear.deleted': 'Удалено вложений: {count}',
  'storage.clear.empty': 'Хранилище уже было пустым',
  'storage.clear.failed': 'Не удалось очистить хранилище',

  // ==================== Плашка хранилища (StorageStatusBanner) ====================
  'storageBanner.fullUnlimited':
    'Хранилище устройства переполнено — браузер отказал в записи новых вложений',
  'storageBanner.full':
    'Хранилище заполнено ({used} из {limit}) — новые вложения не сохраняются на этом устройстве, отправители получают уведомление',
  'storageBanner.warning': 'Хранилище почти заполнено — {percent}% ({used} из {limit})',
  'storageBanner.configure': 'Настроить',

  // ==================== Устройства ====================
  'devices.currentDevice': 'Это устройство',
  'devices.verified': 'Верифицировано',
  'devices.notVerified': 'Не верифицировано',
  'devices.verifiedAt': '(верифицировано: {when})',
  'devices.removing': 'Удаление…',
  'devices.remove': 'Удалить',

  // ==================== Сайдбар: меню пользователя (UserMenu) ====================
  'userMenu.account': 'Аккаунт',
  'userMenu.profile': 'Профиль',
  'userMenu.contacts': 'Контакты',
  'userMenu.favorites': 'Избранное',
  'userMenu.settings': 'Настройки',
  'userMenu.logout': 'Выйти',

  // ==================== Сайдбар: профиль (ProfileModal) ====================
  'profileModal.title': 'Профиль',
  'profileModal.description':
    'Просмотр и редактирование информации о вашем аккаунте',
  'profileModal.usernameLabel': 'Имя пользователя',
  'profileModal.statusLabel': 'Статус',
  'profileModal.usernameEditLabel': 'Логин (имя пользователя)',
  'profileModal.usernamePlaceholder': 'Введите логин',
  'profileModal.usernameCounter': '{count}/50 символов',
  'profileModal.displayNameLabel': 'Имя отображения',
  'profileModal.displayNamePlaceholder': 'Введите имя отображения',
  'profileModal.displayNameCounter': '{count}/100 символов',

  // ==================== Аватары (avatar system) ====================
  'avatar.change': 'Изменить фото',
  'avatar.remove': 'Удалить фото',
  'avatar.processing': 'Обработка изображения…',
  'errors.avatar.processingFailed': 'Не удалось обработать изображение',
  'errors.avatar.unsupportedType': 'Поддерживаются только изображения PNG, JPEG, WebP и GIF',
  'errors.avatar.notAnImage': 'Не удалось прочитать изображение',
  'errors.avatar.tooLarge': 'Не удалось сжать изображение до 45 КБ — выберите другое фото',

  // ==================== Сайдбар: список чатов (ChatList) ====================
  'chatList.searchPlaceholder': 'Поиск...',
  'chatList.typing': 'печатает...',
  'chatList.noMessages': 'Нет сообщений',
  'chatList.chatsNotFound': 'Чаты не найдены',
  'chatList.unknownUser': 'Неизвестный',
  // 'chatList.groupFallback' перенесён в ядро (батч 6): нужен eager-хуку
  // group-message-handler (фолбэк имени группы до обновления списка).
  'chatList.ownMessagePrefix': 'Вы: ',
  'chatList.pullToRefreshHint': 'Потяните для обновления',
  'chatList.pullToRefreshRelease': 'Отпустите для обновления',
  'chatList.groupPinned': 'Закрепленные',
  'chatList.groupChats': 'Чаты',
  'chatList.groupArchived': 'Архив',

  // ==================== Медиа-типы (превью вложений) ====================
  'media.image': 'Изображение',
  'media.video': 'Видео',
  'media.audio': 'Аудио',
  'media.voice': 'Голосовое сообщение',
  'media.file': 'Файл',
  'media.fallback': 'Медиа',
  'media.system': 'Системное',
  'media.messageFallback': 'Сообщение',

  // ==================== Сайдбар: папки ====================
  'folders.tabAll': 'Все',
  'folders.allChats': 'Все чаты',
  'folders.navLabel': 'Папки',
  'folders.manage': 'Управление папками',
  'folders.rename': 'Переименовать',
  'folders.renameTitle': 'Переименовать папку',
  'folders.renameEmpty': 'Введите название папки',
  'folders.renameTooLong': 'Название — не длиннее {max} символов',
  'folders.renameFailed': 'Не удалось переименовать папку',
  'folders.deleteTitle': 'Удалить папку?',
  'folders.deleteConfirm': 'Удалить папку «{name}»? Чаты не будут удалены.',

  // ==================== Сайдбар: оболочка ====================
  'sidebar.newChat': 'Новый чат',

  // ==================== Ошибки профиля (ProfileModal) ====================
  'errors.profile.notAuthenticated': 'Пользователь не аутентифицирован',
  'errors.profile.usernameLength': 'Логин должен содержать от 3 до 50 символов',
  'errors.profile.displayNameLength':
    'Имя отображения не может превышать 100 символов',
  'errors.profile.updateFailed':
    'Не удалось обновить профиль. Попробуйте ещё раз.',

  // ==================== Диалоги чатов (батч 3b: удаление/пересылка/создание/правка/инфо) ====================
  'common.yes': 'Да',
  'common.no': 'Нет',
  // 'common.error' перенесён в ядро (батч 6): нужен eager-графу.
  'common.confirm': 'Подтвердить',
  'common.find': 'Найти',
  'media.attachment': 'Вложение',

  'dialogs.deleteChat.title': 'Удалить чат?',
  'dialogs.deleteChat.groupWarning':
    'Это действие необратимо. Группа будет окончательно удалена у всех участников — вместе с сообщениями и вложениями.',
  'dialogs.deleteChat.chatWarning':
    'Это действие необратимо. Чат будет окончательно удалён у обоих участников — вместе со всей историей сообщений и вложениями.',
  'dialogs.deleteChat.failed': 'Не удалось удалить чат',
  'dialogs.deleting': 'Удаление...',

  'dialogs.forward.title': 'Переслать сообщение',
  'dialogs.forward.from': 'От: {name}',
  'dialogs.forward.attachments': {
    one: '{count} вложение',
    few: '{count} вложения',
    many: '{count} вложений',
  },
  'dialogs.forward.searchPlaceholder': 'Поиск чатов...',
  'dialogs.forward.noChats': 'Чаты не найдены',
  'dialogs.forward.privateChat': 'Личный чат',
  // 'dialogs.membersCount' перенесён в ядро (батч 6): нужен eager-GroupCallOverlay.

  'dialogs.searchByName': 'Поиск по имени...',
  'dialogs.noUsers': 'Пользователи не найдены',

  'dialogs.newChat.title': 'Новый чат',
  'dialogs.newChat.description': 'Найдите пользователя для начала переписки',
  'dialogs.newChat.createGroup': 'Создать группу',
  'dialogs.newChat.write': 'Написать',

  'dialogs.groupEdit.title': 'Редактировать группу',
  'dialogs.groupEdit.description':
    'Измените название, аватар и описание. Изменения видны всем участникам.',
  'dialogs.groupEdit.nameLabel': 'Название группы',
  'dialogs.groupEdit.namePlaceholder': 'Введите название',
  'dialogs.groupEdit.required': 'Обязательно для заполнения',
  'dialogs.groupEdit.descriptionLabel': 'Описание',
  'dialogs.groupEdit.descriptionPlaceholder':
    'Расскажите, о чём эта группа (необязательно)',
  'dialogs.groupEdit.saving': 'Сохранение...',
  'dialogs.groupEdit.noConnection': 'Нет подключения к серверу. Попробуйте позже.',
  'dialogs.groupEdit.nameRequired': 'Название группы не может быть пустым.',
  'dialogs.groupEdit.updated': 'Группа обновлена',
  'dialogs.groupEdit.updateFailed': 'Не удалось обновить группу',
  'dialogs.groupEdit.saveFailed': 'Не удалось сохранить',

  'dialogs.groupCreate.setupTitle': 'Создание группы',
  'dialogs.groupCreate.participantsTitle': 'Добавить участников',
  'dialogs.groupCreate.setupDescription': 'Введите название группы и настройки',
  'dialogs.groupCreate.participantsDescription': 'Выберите участников для группы',
  'dialogs.groupCreate.nameLabel': 'Название группы',
  'dialogs.groupCreate.namePlaceholder': 'Введите название группы',
  'dialogs.groupCreate.settingsLabel': 'Настройки',
  'dialogs.groupCreate.requireApproval': 'Требовать одобрение для вступления',
  'dialogs.groupCreate.historyAccess': 'Доступ к истории',
  'dialogs.groupCreate.historyAll': 'Вся',
  'dialogs.groupCreate.historyFromNow': 'С момента вступления',
  'dialogs.groupCreate.historyNone': 'Нет',
  'dialogs.groupCreate.next': 'Далее',
  'dialogs.groupCreate.back': 'Назад',
  'dialogs.groupCreate.selectedCount': 'Выбрано участников: {count}',
  'dialogs.groupCreate.creating': 'Создание...',
  'dialogs.groupCreate.nameRequired': 'Название группы обязательно',
  'dialogs.groupCreate.nameTooLong': 'Название слишком длинное',

  'dialogs.groupInfo.loadFailed': 'Не удалось загрузить информацию о группе',
  'dialogs.groupInfo.edit': 'Редактировать',
  'dialogs.groupInfo.editGroup': 'Редактировать группу',
  'dialogs.groupInfo.settings': 'Настройки',
  'dialogs.groupInfo.approvalRequired': 'Одобрение на вступление',
  'dialogs.groupInfo.chatHistory': 'История чата',
  'dialogs.groupInfo.historyAll': 'Вся история',
  'dialogs.groupInfo.historyFromNow': 'С момента вступления',
  'dialogs.groupInfo.historyNone': 'Нет доступа',
  'dialogs.groupInfo.creator': 'Создатель',
  'dialogs.groupInfo.invite': 'Приглашение',
  // 'dialogs.groupInfo.copied' («Скопировано!») удалён (батч 7): унификация
  // с messages.copied («Скопировано») — один смысл = один ключ (§6.2);
  // кандидат фазы F закрыт.
  'dialogs.groupInfo.copyLink': 'Скопировать ссылку',
  // ==================== GV2 private groups (feature 2026-12-23) ====================
  'dialogs.groupInfo.pendingTitle': 'Приглашение в группу',
  'dialogs.groupInfo.pendingDescription': 'Вас пригласили в эту группу. Примите приглашение, чтобы участвовать.',
  'dialogs.groupInfo.acceptInvite': 'Принять',
  'dialogs.groupInfo.declineInvite': 'Отклонить',
  'dialogs.groupInfo.inviteAccepted': 'Вы вступили в группу',
  'dialogs.groupInfo.inviteDeclined': 'Приглашение отклонено',
  'dialogs.groupInfo.pendingMembers': 'Ожидают приглашения',
  'dialogs.groupInfo.revokeInvite': 'Отменить приглашение',
  'dialogs.groupInfo.bannedMembers': 'Забаненные',
  'dialogs.groupInfo.unban': 'Разбанить',
  'dialogs.groupInfo.unbanned': 'Участник разбанен',
  'dialogs.groupInfo.banTitle': 'Забанить участника?',
  'dialogs.groupInfo.banDescription': '{name} будет удалён из группы и не сможет вернуться, пока не будет разбанен.',
  'dialogs.groupInfo.revokeLink': 'Отозвать ссылку',
  'dialogs.groupInfo.resetLink': 'Обновить ссылку',
  'dialogs.groupInfo.linkRevoked': 'Ссылка-приглашение отозвана',
  'dialogs.groupInfo.linkReset': 'Ссылка-приглашение обновлена',
  'dialogs.groupInfo.linkDisabled': 'Ссылки-приглашения отключены владельцем',
  'dialogs.groupInfo.accessTitle': 'Права доступа',
  'dialogs.groupInfo.attributesAccess': 'Изменение информации группы',
  'dialogs.groupInfo.memberAddAccess': 'Добавление участников',
  'dialogs.groupInfo.inviteLinkAccess': 'Ссылки-приглашения',
  'dialogs.groupInfo.accessOwnerOnly': 'Только владелец',
  'dialogs.groupInfo.accessAdminAndOwner': 'Админы и владелец',
  'dialogs.groupInfo.accessAllMembers': 'Все участники',
  'dialogs.groupInfo.accessDisabled': 'Отключены',
  'dialogs.groupInfo.accessUpdated': 'Права доступа обновлены',
  'dialogs.groupInfo.accessUpdateFailed': 'Не удалось обновить права доступа',
  'dialogs.groupInfo.notifications': 'Уведомления',
  'dialogs.groupInfo.members': 'Участники ({count})',
  'dialogs.groupInfo.addMember': 'Добавить',
  'dialogs.groupInfo.kickTitle': 'Исключить участника?',
  'dialogs.groupInfo.kickDescription': 'Исключить {name} из группы?',
  'dialogs.groupInfo.addMemberTitle': 'Добавить участника',
  'dialogs.groupInfo.usernameLabel': 'Имя пользователя',
  'dialogs.groupInfo.leaveTitle': 'Покинуть группу?',
  'dialogs.groupInfo.leaveDescription':
    'Вы уверены, что хотите покинуть эту группу?',
  'dialogs.groupInfo.leave': 'Покинуть группу',
  'dialogs.groupInfo.leaveFailed': 'Не удалось покинуть группу',

  // ==================== Группа: операции с участниками (батч 6 — useGroupParticipants) ====================
  'dialogs.groupInfo.roleUpdated': 'Роль обновлена',
  'dialogs.groupInfo.roleUpdateFailed': 'Не удалось обновить роль',
  'dialogs.groupInfo.participantRemoved': 'Участник исключён',
  'dialogs.groupInfo.participantRemoveFailed': 'Не удалось исключить участника',
  'dialogs.groupInfo.participantAdded': 'Участник добавлен',
  'dialogs.groupInfo.participantAddFailed': 'Не удалось добавить участника',

  // ==================== Мьют чата: остаток времени (батч 6 — use-chat-mute) ====================
  'mute.remaining.minutes': '{count} мин',
  'mute.remaining.hoursMinutes': '{hours} ч {minutes} мин',
  'mute.remaining.hours': '{count} ч',
  'mute.remaining.daysHours': '{days} д {hours} ч',
  'mute.remaining.days': '{count} д',

  'dialogs.quote.jumpToMessage': 'Нажмите, чтобы перейти к сообщению',

  // ==================== Контакты (батч 4) ====================
  'contacts.searchPlaceholder': 'Поиск контактов...',
  'contacts.add': 'Добавить контакт',
  'contacts.notFound': 'Контакты не найдены',
  'contacts.empty': 'Контактов пока нет',
  'contacts.favorites': 'Избранные',
  'contacts.all': 'Все контакты',
  'contacts.openChat': 'Открыть чат',
  'contacts.openChatWith': 'Открыть чат с {name}',
  'contacts.addToFavorites': 'Добавить в избранное',
  'contacts.removeFromFavorites': 'Убрать из избранного',

  'contacts.addDialog.description': 'Найдите пользователя по имени или логину',
  'contacts.addDialog.searchPlaceholder': 'Имя или логин (минимум 2 символа)',
  'contacts.addDialog.noResults': 'Пользователи не найдены',
  'contacts.addDialog.addButton': 'Добавить',
  'contacts.addDialog.searchFailed': 'Ошибка поиска',
  'contacts.addDialog.addFailed': 'Ошибка добавления контакта',

  'contacts.editDialog.title': 'Редактировать контакт',
  'contacts.editDialog.description': 'Имя, аватар, заметки и статус избранного',
  'contacts.editDialog.displayName': 'Отображаемое имя',
  'contacts.editDialog.displayNamePlaceholder': 'Введите отображаемое имя',
  'contacts.editDialog.notes': 'Заметки',
  'contacts.editDialog.notesPlaceholder': 'Заметки о контакте (необязательно)',
  'contacts.editDialog.favorite': 'Избранный контакт',
  'contacts.editDialog.saveFailed': 'Не удалось сохранить',
  'contacts.editDialog.avatarPersonal': 'Личное фото — видно только вам на этом устройстве',
  'contacts.editDialog.resetAvatar': 'Вернуть аватар контакта',

  'contacts.info.title': 'Информация о контакте',
  'contacts.info.media': 'Медиа в чате',
  'contacts.info.rename': 'Переименовать',
  'contacts.info.addToContacts': 'Добавить в контакты',
  'contacts.info.loadFailed': 'Не удалось загрузить информацию о пользователе',
  'contacts.info.deleteTitle': 'Удалить контакт?',
  'contacts.info.deleteDescription':
    'Контакт будет удалён из адресной книги. История чата сохранится.',
  'contacts.info.deleteFailed': 'Не удалось удалить контакт',
  'contacts.info.addConfirmTitle': 'Добавить в контакты?',
  'contacts.info.addConfirmDescription': '{name} появится в вашем списке контактов',
  'contacts.info.addFailed': 'Не удалось добавить контакт',

  'contacts.media.all.images': 'Все изображения в этом чате',
  'contacts.media.all.videos': 'Все видео в этом чате',
  'contacts.media.all.audio': 'Все аудио в этом чате',
  'contacts.media.all.files': 'Все файлы в этом чате',
  'contacts.media.empty.images': 'Нет изображений в этом чате',
  'contacts.media.empty.videos': 'Нет видео в этом чате',
  'contacts.media.empty.audio': 'Нет аудио в этом чате',
  'contacts.media.empty.files': 'Нет файлов в этом чате',
  'contacts.media.downloadFailed': 'Не удалось скачать файл',
  'contacts.media.notInCache': 'Файл не найден в кэше',
  'contacts.media.loadMore': 'Загрузить ещё (осталось: {count})',

  // ==================== Синхронизация устройств (батч 4) ====================
  'sync.newDevice': 'Новое устройство',
  'sync.deviceFallback': 'Устройство',
  'sync.errorTitle': 'Ошибка синхронизации',
  'sync.title': 'Синхронизация',

  'sync.invite.title': 'Запрос на синхронизацию',
  'sync.invite.description':
    'Новое устройство хочет синхронизироваться с вашей историей сообщений',
  'sync.invite.securityNote':
    'История будет передана на новое устройство со сквозным шифрованием.',
  'sync.invite.notNow': 'Не сейчас',
  'sync.invite.reject': 'Отклонить',
  'sync.invite.allow': 'Разрешить',
  'sync.invite.requestedJustNow': 'Запрошено только что',
  'sync.invite.requestedMinutesAgo': 'Запрошено {count} мин. назад',

  'sync.toast.accepting': 'Принятие синхронизации с {device}...',
  'sync.toast.transferStarted': 'Начинаем передачу данных на {device}',
  'sync.toast.acceptFailed': 'Не удалось принять приглашение',
  'sync.toast.donorAccepted':
    'Устройство приняло приглашение. Начинаем получение данных...',
  'sync.toast.preparing': 'Подготовка данных для передачи...',
  'sync.toast.sent': 'Данные успешно переданы',
  'sync.toast.sendFailed': 'Не удалось отправить данные',
  'sync.toast.receiving': 'Получение данных...',
  'sync.toast.received': 'Данные успешно синхронизированы',
  'sync.toast.applyFailed': 'Не удалось применить данные',

  'sync.progress.title': 'Синхронизация устройств',
  'sync.progress.searching': 'Поиск устройств...',
  'sync.progress.searchingDesc': 'Ищем другие устройства для синхронизации',
  'sync.progress.waiting': 'Ожидание подтверждения...',
  'sync.progress.waitingDesc': 'Подтвердите синхронизацию на одном из ваших устройств',
  'sync.progress.connected': 'Связь с {name} установлена',
  'sync.progress.starting': 'Начинаем передачу...',
  'sync.progress.noDevices': 'Нет доступных устройств',
  'sync.progress.noDevicesDesc':
    'Другие устройства не в сети. Повторите, когда одно из них подключится.',
  'sync.progress.timeout': 'Время ожидания истекло',
  'sync.progress.timeoutDesc':
    'Ни одно устройство не ответило за 30 секунд. Попробуйте ещё раз.',
  'sync.progress.rejected': 'Запрос отклонён',
  'sync.progress.rejectedDesc': 'Запрос на синхронизацию отклонён. Попробуйте ещё раз.',
  'sync.progress.preparingDonor': 'Подготовка истории...',
  'sync.progress.preparingDonorDesc': 'Собираем и шифруем ваши сообщения',
  'sync.progress.preparingReceiver': 'Подготовка к приёму...',
  'sync.progress.preparingReceiverDesc': 'Готовимся принять историю',
  'sync.progress.sending': 'Отправка истории...',
  'sync.progress.transferringTo': 'Передача на {name}',
  'sync.progress.receiving': 'Получение истории...',
  'sync.progress.loadingFrom': 'Загрузка сообщений с {name}',
  'sync.progress.done': 'Синхронизация завершена!',
  'sync.progress.doneDesc': 'Ваши сообщения синхронизированы',
  'sync.progress.failed': 'Синхронизация не удалась',
  'sync.progress.failedFallback': 'Во время синхронизации произошла ошибка',
  'sync.progress.messages': {
    one: '{current} / {total} сообщение',
    few: '{current} / {total} сообщения',
    many: '{current} / {total} сообщений',
  },
  'sync.progress.retry': 'Повторить синхронизацию',
  'sync.progress.dismiss': 'Скрыть',

  // ==================== Композер сообщения ====================
  'composer.placeholder': 'Написать сообщение...',
  'composer.placeholderOffline': 'Нет подключения...',
  'composer.offlineNotice': 'Нет подключения к серверу. Сообщение будет отправлено после восстановления связи',
  'composer.send': 'Отправить сообщение',
  'composer.attach': 'Прикрепить вложение',
  'composer.emoji': 'Выбрать эмодзи',
  'composer.attachPhoto': 'Фото',
  'composer.attachVideo': 'Видео',
  'composer.attachAudio': 'Аудио',
  'composer.attachFile': 'Файл',
  'composer.attachmentsCount': {
    one: 'Вложение ({count})',
    few: 'Вложения ({count})',
    many: 'Вложений ({count})',
  },
  'composer.sendFiles': 'Отправить файлы',
  'composer.removeAttachment': 'Убрать вложение',
  'composer.cancelReply': 'Отменить цитату',
  'composer.recordingHint': '← Отмена · ↑ Блок',
  'composer.mode.voice': 'Голосовое (удерживайте для записи)',
  'composer.mode.voiceRecording': 'Запись голосового',
  'composer.mode.video': 'Видео (удерживайте для записи)',
  'composer.mode.videoRecording': 'Запись видео',
  'composer.mode.videonote': 'Кружок (удерживайте для записи)',
  'composer.mode.videonoteRecording': 'Запись кружка',
  'composer.stopRecording': 'Остановить запись и отправить',
  'composer.cancelRecording': 'Отменить запись',
  'composer.lockRecording': 'Заблокировать запись',
  'composer.flipCamera': 'Сменить камеру',
  'composer.quoteSelected': 'Цитировать выделенное',

  // ==================== A11y: доступные имена icon-only контролов (§6.3, план 005 фаза C) ====================
  'access.play': 'Воспроизвести',
  'access.pause': 'Пауза',
  'access.download': 'Скачать',
  'access.voiceCall': 'Голосовой звонок',
  'access.videoCall': 'Видеозвонок',
  'access.search': 'Поиск',
  'access.chatActions': 'Действия с чатом',
  'access.contactActions': 'Действия с контактом',
  'access.memberActions': 'Действия с участником',
  'access.edit': 'Редактировать',
  'access.jumpToPinned': 'Перейти к закреплённому сообщению',
  'access.unpin': 'Открепить сообщение',
  'access.showPassword': 'Показать пароль',
  'access.hidePassword': 'Скрыть пароль',
  'access.selectFolder': 'Выбрать папку {name}',
  'access.isFavorite': 'Избранный контакт',
} as const;

export type FeaturesDictionary = typeof ruFeatures;
