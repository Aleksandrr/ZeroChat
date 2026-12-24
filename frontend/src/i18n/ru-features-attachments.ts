/**
 * Словарь ZeroChat — ФИЧИ: вложения (батч 5, план 005 E1).
 *
 * Отправка файлов, превью, drag&drop, галерея, запись голос/видео,
 * ошибки загрузки. Кириллические строки UI — только в src/i18n/
 * (RULES.md §6.4). Вынесен из ru-features.ts по §1.11 (файлы <= 500 строк).
 */

export const ruFeaturesAttachments = {

  // ==================== Вложения: режимы отправки (батч 5, план 005 E1) ====================
  'common.next': 'Далее',
  'common.processing': 'Обработка...',
  'attachments.mode.photo': 'Фото',
  'attachments.mode.video': 'Видео',
  'attachments.mode.audio': 'Аудио',
  'attachments.mode.file': 'Файл',
  'attachments.mode.image': 'Изображение',
  'attachments.mode.photoDescription': 'Сжать изображение',
  'attachments.mode.videoDescription': 'Сжать видео',
  'attachments.mode.audioDescription': 'Конвертировать в MP3',
  'attachments.mode.fileDescription': 'Отправить как есть',
  'attachments.mode.sendAsFile': 'Отправить как файл',
  'attachments.mode.sendNoCompression': 'Отправить без сжатия',
  'attachments.mode.compressPhoto': 'Сжать и отправить как фото',
  'attachments.mode.compressVideo': 'Сжать и отправить как видео',
  'attachments.modeTitle.photo': 'Отправить фото',
  'attachments.modeTitle.video': 'Отправить видео',
  'attachments.modeTitle.audio': 'Отправить аудио',
  'attachments.modeTitle.file': 'Отправить файл',
  'attachments.modeDescription.photo':
    'Выберите изображения для отправки. Фотографии будут сжаты для экономии трафика.',
  'attachments.modeDescription.video':
    'Выберите видеофайлы для отправки. Видео будут сжаты с сохранением качества.',
  'attachments.modeDescription.audio':
    'Выберите аудиофайлы для отправки. Аудио будут конвертированы в MP3.',
  'attachments.modeDescription.file':
    'Выберите файлы для отправки. Любые типы файлов поддерживаются.',

  // ==================== Вложения: диалог отправки ====================
  'attachments.dialog.title': 'Отправить файл',
  'attachments.dialog.previewTitle': 'Подготовка файлов',
  'attachments.dialog.sendingTitle': 'Отправка...',
  'attachments.dialog.selectDescription':
    'Выберите файлы для отправки. Поддерживаются изображения, видео, аудио и другие файлы.',
  'attachments.dialog.previewDescription':
    'Проверьте файлы перед отправкой. Вы можете добавить ещё файлы или удалить ненужные.',
  'attachments.dialog.sendingDescription': 'Идёт отправка файлов. Пожалуйста, подождите.',
  'attachments.dialog.sendingFiles': 'Отправка файлов...',
  'attachments.dialog.send': 'Отправить',
  'attachments.dialog.sendWithCount': 'Отправить ({count})',
  'attachments.dialog.cancelSending': 'Отменить',
  'attachments.dialog.wrongType': 'Неверный тип файла',
  'attachments.dialog.wrongTypeFiles': '{files} не соответствуют режиму «{mode}»',

  // ==================== Вложения: шаг выбора ====================
  'attachments.select.dropHere': 'Отпустите файлы здесь',
  'attachments.select.dropTo': 'Перетащите файлы сюда',
  'attachments.select.orClick': 'или нажмите для выбора',
  'attachments.select.maxSize': 'Максимальный размер файла: {size}',
  'attachments.select.selectedFiles': 'Выбранные файлы:',

  // ==================== Вложения: шаг превью ====================
  'attachments.preview.sendMode': 'Режим отправки:',
  'attachments.preview.originalSize': 'Исходный размер: {size}',
  'attachments.preview.compressedSize': 'После сжатия: {size}',
  'attachments.preview.saved': 'Экономия: {size}',
  'attachments.preview.addMore': 'Добавить файлы',
  'attachments.preview.captionLabel': 'Подпись (необязательно)',
  'attachments.preview.captionPlaceholder': 'Добавьте подпись к файлу...',

  // ==================== Вложения: статусы в превью ====================
  'attachments.status.added': 'Добавлен ({size})',
  'attachments.status.uploading': 'Отправка...',
  'attachments.status.sent': 'Отправлено',
  'attachments.status.compressed': '(сжато: {percent}%)',
  'attachments.status.saved': '(-{percent}%)',
  'attachments.status.error': 'Ошибка',

  // ==================== Вложения: загрузка и расшифровка ====================
  'attachments.loadingAudio': 'Загрузка аудио...',
  'attachments.loading': 'Загрузка...',
  'attachments.decrypting': 'Расшифровка...',
  'attachments.imageLoadFailed': 'Не удалось загрузить изображение',
  'attachments.noData': 'Нет данных вложения',
  'attachments.expired':
    'Медиа истекло на сервере и не сохранилось на этом устройстве',
  'attachments.loadFailed': 'Не удалось загрузить вложение',

  // ==================== Вложения: a11y воспроизведения ====================
  'attachments.playbackRate': 'Скорость воспроизведения',
  'attachments.playbackPosition': 'Позиция воспроизведения',
  'attachments.videonotePlay': 'Видеосообщение-кружок: воспроизвести',
  'attachments.videonoteUnmute': 'Включить звук видеосообщения',
  'attachments.videonoteMute': 'Выключить звук видеосообщения',
  'attachments.captionsUnavailable': 'Субтитры недоступны',

  // ==================== Вложения: drag & drop ====================
  'attachments.drop.sendCount': {
    one: 'Отправить {count} файл',
    few: 'Отправить {count} файла',
    many: 'Отправить {count} файлов',
  },
  'attachments.drop.cancelHint': 'Отмена — отпустите файлы вне зон',

  // ==================== Вложения: результаты и ошибки ====================
  'attachments.sentTitle': 'Отправлено',
  'attachments.sentCount': {
    one: 'Отправлен {count} файл',
    few: 'Отправлено {count} файла',
    many: 'Отправлено {count} файлов',
  },
  'attachments.error.tooLarge': 'Файл слишком большой',
  'attachments.error.tooLargeDesc': '{name} ({size}) превышает лимит {limit}',
  'attachments.error.notAuthenticated': 'Пользователь не авторизован',
  'attachments.error.noRecipient': 'Не удалось определить получателя',
  'attachments.error.sendFailedTitle': 'Ошибка отправки',
  'attachments.error.sendFailed': 'Ошибка отправки файлов',
  'attachments.error.processingTitle': 'Ошибка обработки',
  'attachments.error.processingFailed': 'Ошибка обработки файла',
  'attachments.error.fileWithError': '{name}: {message}',
  'attachments.error.noFilesReady': 'Нет файлов для отправки или все файлы пустые',
  'attachments.error.zeroSize': 'Файл {name} имеет нулевой размер после обработки',
  'attachments.error.noRecipientDevices': 'У получателя нет активных устройств',

  // ==================== Вложения: запись (голос/видео/кружок) ====================
  'attachments.recording.videoError': 'Ошибка записи видео',
  'attachments.recording.videoErrorDesc': 'Произошла ошибка при записи.',
  'attachments.recording.cameraError': 'Ошибка доступа к камере',
  'attachments.recording.videoStartDenied':
    'Не удалось начать запись видео. Разрешите доступ к камере.',
  'attachments.recording.videoStartNoCamera':
    'Не удалось начать запись видео. Камера не найдена.',
  'attachments.recording.videoStartFailed':
    'Не удалось начать запись видео. {message}',
  'attachments.recording.flipBlocked': 'Нельзя переключить камеру во время записи',
  'attachments.recording.flipBlockedDesc': 'Остановите запись и начните заново',
  'attachments.recording.httpsRequired': 'Требуется HTTPS',
  'attachments.recording.httpsRequiredDesc':
    'Запись голоса работает только по HTTPS. Используйте защищённое соединение.',
  'attachments.recording.unsupported': 'Не поддерживается',
  'attachments.recording.unsupportedDesc':
    'Ваш браузер не поддерживает запись аудио. Попробуйте другой браузер.',
  'attachments.recording.voiceError': 'Ошибка записи',
  'attachments.recording.voiceErrorDesc':
    'Произошла ошибка при записи аудио. Попробуйте ещё раз.',
  'attachments.recording.micError': 'Ошибка доступа к микрофону',
  'attachments.recording.voiceStartDenied':
    'Не удалось начать запись. Разрешите доступ к микрофону в настройках браузера.',
  'attachments.recording.voiceStartNoMic':
    'Не удалось начать запись. Микрофон не найден. Убедитесь, что он подключён.',
  'attachments.recording.voiceStartBusy':
    'Не удалось начать запись. Микрофон занят другим приложением.',
  'attachments.recording.voiceStartFailed': 'Не удалось начать запись. {message}',
  'attachments.recording.unknownError': 'Неизвестная ошибка',

  // ==================== Галерея изображений (просмотр вложений) ====================
  'gallery.title': 'Галерея изображений',
  'gallery.description': 'Просмотрщик изображений с навигацией и масштабированием',
  'gallery.prev': 'Предыдущее изображение',
  'gallery.next': 'Следующее изображение',
  'gallery.zoomOut': 'Уменьшить',
  'gallery.zoomIn': 'Увеличить',
  'gallery.resetZoom': 'Сбросить масштаб',

} as const;

export type FeaturesAttachmentsDictionary = typeof ruFeaturesAttachments;
