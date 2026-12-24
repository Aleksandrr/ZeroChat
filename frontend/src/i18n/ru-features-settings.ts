/**
 * Словарь настроек и служебных поверхностей (батч 7, план 005 E3 —
 * RULES.md §6.4, §1.11): панель уведомлений, safety numbers, папки,
 * мобильная навигация, офлайн-индикатор, верификация устройства.
 *
 * Роуты регистрируют словарь в beforeLoad — t() безопасен.
 */

export const ruFeaturesSettings = {
  // ==================== Настройки: уведомления (панель) ====================
  'notifSettings.permission.title': 'Разрешение браузера',
  'notifSettings.permission.granted': 'Разрешено — системные уведомления включены',
  'notifSettings.permission.denied':
    'Запрещено. Разрешите уведомления в настройках сайта (иконка замка в адресной строке)',
  'notifSettings.permission.default':
    'Не запрошено — нажмите «Разрешить», чтобы получать уведомления',
  'notifSettings.permission.unsupported':
    'Браузер не поддерживает системные уведомления',
  'notifSettings.permission.allow': 'Разрешить',
  'notifSettings.grantedToast': 'Уведомления разрешены',
  'notifSettings.deniedToast': 'Уведомления запрещены в браузере',

  'notifSettings.dnd.title': 'Не беспокоить',
  'notifSettings.dnd.active': 'Включено ещё {time} — уведомления скрыты',
  'notifSettings.dnd.inactive': 'Временно скрыть все уведомления',
  'notifSettings.dnd.offNow': 'Выключить сейчас',

  'notifSettings.mutedChats.title': 'Отключённые чаты ({count})',
  'notifSettings.mutedChats.description': 'Уведомления для этих чатов выключены',
  'notifSettings.mutedChats.forever': 'навсегда',
  'notifSettings.mutedChats.remaining': 'ещё {time}',
  'notifSettings.mutedChats.enableFailed': 'Не удалось включить уведомления',
  'notifSettings.mutedChats.fallbackName': 'Чат',

  'notifSettings.title': 'Уведомления',
  'notifSettings.master.description': 'Показывать уведомления о новых сообщениях',
  'notifSettings.sound.title': 'Звук',
  'notifSettings.sound.description': 'Проигрывать звук при новых сообщениях',
  'notifSettings.melody.title': 'Мелодия',
  'notifSettings.melody.description': 'Звук уведомления',
  'notifSettings.melody.test': 'Проверить',
  'notifSettings.previews.title': 'Текст в уведомлении',
  'notifSettings.previews.description':
    'Показывать содержание сообщения (иначе «Новое сообщение»)',
  'notifSettings.dm.title': 'Личные чаты',
  'notifSettings.dm.description': 'Уведомления о сообщениях в диалогах',
  'notifSettings.groups.title': 'Группы',
  'notifSettings.groups.description': 'Уведомления о сообщениях в группах',
  'notifSettings.vibration.title': 'Вибрация',
  'notifSettings.vibration.description': 'Вибрация на мобильных устройствах',

  // ==================== Safety numbers (панель и диалог) ====================
  'safety.notInitialized': 'Signal Protocol ещё не инициализирован',
  'safety.notInitializedHint':
    'Откройте чат или подождите несколько секунд — ключи загружаются автоматически.',
  'safety.empty': 'Нет контактов для верификации',
  'safety.emptyHint': 'Начните чат с кем-нибудь, чтобы увидеть safety number.',
  'safety.intro':
    'Safety number — уникальный код для каждого контакта. Сравните его с собеседником другим каналом (лично, по телефону), чтобы убедиться, что переписка не перехвачена.',
  'safety.compareHint':
    'Сравните этот код с собеседником другим каналом (лично, по телефону), чтобы убедиться, что переписка не перехвачена.',
  'safety.contactsCount': {
    one: '{count} контакт',
    few: '{count} контакта',
    many: '{count} контактов',
  },
  'safety.refresh': 'Обновить',
  'safety.noKey': 'Нет ключа — откройте чат',
  'safety.confirmNewKey': 'Подтвердить новый ключ',
  'safety.verified': 'Контакт подтверждён',
  // ==================== QR safety numbers (feature 2026-12-23) ====================
  'safety.qrShow': 'Показать QR',
  'safety.qrHide': 'Скрыть QR',
  'safety.qrScan': 'Сканировать',
  'safety.qrShowHint': 'Наведите камеру собеседника на этот код — обе стороны сверятся автоматически',
  'safety.qrMismatch': 'QR-код не совпал: ключи или идентификаторы различаются. Убедитесь, что сканируете код нужного контакта.',
  'safety.qrCameraUnavailable': 'Камера недоступна',
  'safety.qrImageLabel': 'QR-код для сверки ключей безопасности',
  'settings.safety.qrScanTitle': 'Сканирование QR-кода',
  'settings.safety.qrScanDescription': 'Наведите камеру на QR-код собеседника, чтобы сверить ключи безопасности',
  'safety.keyChanged':
    'Ключ собеседника изменился. Возможно, устройство сменилось или переписка перехвачена. Сравните safety number другим каналом, прежде чем доверять новому ключу.',
  'safety.noKeyTitle': 'Нет сохранённого ключа для этого контакта.',
  'safety.noKeyHint':
    'Откройте чат и отправьте/получите первое сообщение, чтобы ключ появился на сервере.',
  // Живой TOFU-контроль (#68): предупреждение при расхождении identity-ключа
  // в момент приёма сообщения, установившего новую сессию.
  'safety.identityChangedTitle': 'Ключ собеседника изменился',
  'safety.identityChangedToast':
    'Identity-ключ «{username}» отличается от сохранённого: возможно, переустановка или перехват. Сверьте safety number в настройках → «Безопасность».',

  // ==================== Папки: управление (диалог) ====================
  'folders.management.description':
    'Создавайте и управляйте папками для организации чатов',
  'folders.nameLabel': 'Название папки',
  'folders.namePlaceholder': 'Новая папка',
  'folders.colorLabel': 'Цвет',
  'folders.listTitle': 'Папки',
  'folders.emptyList': 'Нет созданных папок',
  'folders.chatsIn': 'Чаты в папке «{name}»',
  'folders.unnamedChat': 'Безымянный чат',
  'common.create': 'Создать',

  // ==================== Мобильная навигация ====================
  'nav.chats': 'Чаты',
  'nav.contacts': 'Контакты',
  'nav.settings': 'Настройки',
  'nav.profile': 'Профиль',

  // ==================== Офлайн-индикатор ====================
  'offline.noConnection': 'Нет подключения к интернету',
  // «Подключение восстановлено» — переиспользуем ws.reconnected из ядра
  // (§6.2: один смысл = один ключ; слой другой, текст и смысл те же).

  // ==================== Верификация устройства (экран в routes/index) ====================
  'verification.requiredTitle': 'Требуется верификация устройства',
  'verification.requiredDescription':
    'Подтвердите, что это действительно вы, введя код из системного чата.',
} as const;

export type FeaturesSettingsDictionary = typeof ruFeaturesSettings;
