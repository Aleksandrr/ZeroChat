/**
 * Словарь ZeroChat — ФИЧИ АВТОРИЗАЦИИ И БЕЗОПАСНОСТИ: экран входа,
 * верификация устройств, резервные коды (P0-1), настройки безопасности.
 * Чанк ru-features.ts (RULES.md §6.4, план 004; сплит §1.11).
 */

export const ruFeaturesAuth = {

  // ==================== Экран входа (AuthPage) ====================
  'auth.subtitle': 'Безопасный мессенджер',
  'auth.tab.login': 'Вход',
  'auth.tab.register': 'Регистрация',
  'auth.login.usernameLabel': 'Имя пользователя',
  'auth.login.usernamePlaceholder': 'Введите имя пользователя',
  'auth.login.passwordLabel': 'Пароль',
  'auth.login.passwordPlaceholder': 'Введите пароль',
  'auth.login.submit': 'Войти',
  'auth.login.submitting': 'Вход...',
  'auth.login.failed': 'Ошибка входа',
  'auth.register.inviteLabel': 'Инвайт-код',
  'auth.register.invitePlaceholder': 'Код приглашения от администратора сервера',
  'auth.register.usernameLabel': 'Имя пользователя',
  'auth.register.usernamePlaceholder': 'Придумайте имя пользователя',
  'auth.register.displayNameLabel': 'Отображаемое имя (опционально)',
  'auth.register.displayNamePlaceholder': 'Как вас видят другие',
  'auth.register.passwordLabel': 'Пароль',
  'auth.register.passwordPlaceholder': 'Минимум 8 символов: A-Z, a-z, 0-9, !@#$%',
  'auth.register.confirmPasswordLabel': 'Подтвердите пароль',
  'auth.register.confirmPasswordPlaceholder': 'Повторите пароль',
  'auth.register.submit': 'Создать аккаунт',
  'auth.register.submitting': 'Регистрация...',
  'auth.register.failed': 'Ошибка регистрации',
  'auth.register.inviteRequired':
    'Регистрация только по приглашению: введите инвайт-код',
  'auth.register.passwordRequirementsTitle': 'Требования к паролю:',
  'auth.verification.rejected':
    'Верификация отклонена. Для продолжения необходимо подтвердить устройство.',

  // ==================== Верификация устройства ====================
  'deviceVerification.title': 'Верификация нового устройства',
  'deviceVerification.description': 'Введите 6-значный код из системного чата',
  'deviceVerification.codeIncomplete': 'Код должен состоять из 6 цифр',
  'deviceVerification.invalidCode': 'Неверный код',
  'deviceVerification.attemptsRemaining': '{message}. Осталось попыток: {count}',
  'deviceVerification.verifyFailed': 'Ошибка верификации',
  'deviceVerification.sendFailed': 'Не удалось отправить код',
  'deviceVerification.submit': 'Подтвердить',
  'deviceVerification.checking': 'Проверка...',
  'deviceVerification.resend': 'Отправить код снова',
  'deviceVerification.resending': 'Отправка...',
  'deviceVerification.resendIn': {
    one: 'Отправить код через {count} секунду',
    few: 'Отправить код через {count} секунды',
    many: 'Отправить код через {count} секунд',
  },
  'deviceVerification.hint': 'Код действует 3 минуты. Код отправлен в системный чат.',
  'deviceVerification.noDevicesOnline': 'Ни одно подтверждённое устройство не в сети. Войдите на устройстве, где вы уже авторизованы, и запросите код там — или используйте резервный код ниже.',
  'deviceVerification.useBackupCode': 'Использовать резервный код',
  'deviceVerification.backupCodeLabel': 'Резервный код',
  'deviceVerification.backupCodePlaceholder': 'XXXXX-XXXXX',
  'deviceVerification.backupCodeHint': 'Одноразовый код из раздела Настройки → Безопасность → Резервные коды.',
  'deviceVerification.backupCodeSubmit': 'Подтвердить резервным кодом',
  'deviceVerification.backupCodeInvalid': 'Неверный или уже использованный резервный код',
  'deviceVerification.backupCodeVerifying': 'Проверка кода...',
  'deviceVerification.backToCode': 'Вернуться к коду из чата',

  // ==================== Настройки: безопасность ====================
  'settings.security.title': 'Безопасность',
  'settings.security.encryption': 'шифрование',
  'settings.security.e2eDescription': 'Все сообщения защищены',
  'settings.security.enabled': 'Включено',

  // ==================== Активные сессии (P1-4) ====================
  'settings.sessions.title': 'Активные сессии',
  'settings.sessions.loading': 'Загрузка...',
  'settings.sessions.unavailable': 'Список сессий недоступен',
  'settings.sessions.unknownDevice': 'Неизвестное устройство',
  'settings.sessions.current': 'Текущая',
  'settings.sessions.lastActivity': 'Активность: {when}',
  'settings.sessions.created': 'Создана: {when}',
  'settings.sessions.revoke': 'Завершить',
  'settings.sessions.revokeConfirm': 'Завершить сессию?',
  'settings.sessions.revoked': 'Сессия завершена',
  'settings.sessions.revokeFailed': 'Не удалось завершить сессию',
  'settings.sessions.refresh': 'Обновить список сессий',
  'settings.sessions.count': {
    one: '{count} активная сессия',
    few: '{count} активные сессии',
    many: '{count} активных сессий',
  },

  // ==================== Резервные коды (P0-1) ====================
  'settings.backupCodes.title': 'Резервные коды',
  'settings.backupCodes.loading': 'Загрузка...',
  'settings.backupCodes.statusUnavailable': 'Статус недоступен',
  'settings.backupCodes.remaining': {
    one: 'Остался {count} неиспользованный код',
    few: 'Осталось {count} неиспользованных кода',
    many: 'Осталось {count} неиспользованных кодов',
  },
  'settings.backupCodes.generate': 'Сгенерировать',
  'settings.backupCodes.generateFailed': 'Не удалось сгенерировать коды',
  'settings.backupCodes.copyFailed': 'Не удалось скопировать',
  'settings.backupCodes.confirmTitle': 'Сгенерировать новые коды?',
  'settings.backupCodes.confirmDescription': 'Все прежние резервные коды перестанут работать, даже неиспользованные. Это действие нельзя отменить.',
  'settings.backupCodes.confirmAction': 'Сгенерировать заново',
  'settings.backupCodes.generatedTitle': 'Ваши резервные коды',
  'settings.backupCodes.generatedDescription': 'Сохраните эти коды в надёжном месте — они показываются только один раз.',
  'settings.backupCodes.warning': 'Коды не передаются повторно и хранятся на сервере только в виде хеша. Если вы их потеряете — восстановление доступа будет невозможно.',
  'settings.backupCodes.copyAll': 'Скопировать все',
  'settings.backupCodes.copied': 'Скопировано',
  'settings.backupCodes.download': 'Скачать',
  'settings.backupCodes.done': 'Готово',
  'settings.backupCodes.fileHeader': 'ZeroChat — одноразовые резервные коды. Каждый код действует один раз.',
  'settings.security.contactsVerification': 'Верификация контактов',
  'settings.security.contactsVerificationDescription':
    'Safety numbers для каждого контакта — защита от перехвата',
  'settings.security.logoutAll': 'Выйти из всех устройств',
  'settings.security.logoutAllDescription': 'Завершить все активные сессии, включая текущую',
  'settings.security.logout': 'Выйти',
  'settings.logoutAllConfirm.title': 'Выйти из всех устройств?',
  'settings.logoutAllConfirm.description':
    'Это действие завершит все активные сессии, включая текущую. Вам потребуется заново войти на каждом устройстве.',
  'settings.logoutAllConfirm.confirm': 'Выйти из всех устройств',
  'settings.logoutAll.success': 'Вы вышли из всех устройств',
  'settings.logoutAll.failed': 'Не удалось выйти',
  'settings.devices.deleteFailed': 'Не удалось удалить устройство',
} as const;

export type FeaturesAuthDictionary = typeof ruFeaturesAuth;
