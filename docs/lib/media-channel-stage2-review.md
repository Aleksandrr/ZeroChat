# Ревью этапа 2 — E2EE-медиа-канал + кружочки (pre-integration)

Статус:      готов к интеграции (после решения вопросов §6)
Дата:        2026-09-18 (итерация #27)
Источники:   карантин-тар 20260917 (88 файлов, SHA256 06b397d9, восстановлен
             в итерации #26) + полные деревья task17/task18 от 2026-09-09
             (стейджинг /tmp/my-project, выжили волны сбоев).
Замена:      quarantine-review.md §2 строка «E2EE-медиа канал» — детализация
             до файлового уровня с учётом потерь волны №4.

## 1. Архитектура (резюме)

Вложения уходят из base64-внутри-WS-кадра в отдельный поток:
клиент шифрует файл случайным AES-256-GCM ключом → стримит opaque-блоб
на `POST /api/media` (raw octet-stream) → ссылка `mediaId` едет в JSON
внутри Signal-конверта вместе с key/IV → сервер видит только шифротекст.
Сервер линкует медиа к чату при первом упоминании в сообщении
(first-wins, owner-only), доступ — владелец или участник чата.

Решает: R-3 (амплитуда памяти WS-кадра), аудит-рекомендацию P1-2,
бюджет кадра с фан-аутом на устройства (20 МБ бюджет → конверсия
крупных inline-вложений в streaming, largest-first).

## 2. Матрица полноты

Легенда: Q = карантин-тар 17.09, T17 = дерево task17 09.09,
«идентичны» = побайтово (md5). HEAD = текущее состояние после #25.

| Слой | Файл | Источник | Состояние |
|---|---|---|---|
| backend | routes/media.ts (212) | Q+T17, идентичны | финал |
| backend | services/media.ts (319) | Q+T17, идентичны | финал |
| backend | миграция 20260909150000_add_media_objects | Q | финал |
| backend | __tests__/media.integration.test.ts | Q | финал (14 кейсов: auth, CT, sha256, stream-cap, empty, IDOR ×3, 404-без-фс) |
| frontend | lib/media/media-crypto.ts (128) | Q+T17, идентичны | финал |
| frontend | lib/media/attachment-pipeline.ts (157) | Q+T17, идентичны | финал |
| frontend | lib/media/media-resolver.ts (218) | Q+T17, идентичны | финал |
| frontend | services/media.ts (119) | Q+T17, идентичны | финал |
| frontend | lib/media/waveform.ts (106) | только Q | финал (computeWaveform + reset для тестов) |
| frontend | lib/media/ffmpeg.ts (87) | только Q | финал (ленивый shared-loader, таймауты 30с/120с) |
| frontend | public/ffmpeg/esm/* (32 МБ wasm) | только Q | vendored-ядро |
| frontend | __tests__: media-crypto, attachment-pipeline, media-resolver, media-fixes | Q | финал |
| интеграция backend | helpers.ts +33 (linkMediaForChat) | только T17 | применяется к HEAD |
| интеграция backend | server.ts (+register mediaRoutes, CSP media-src blob:) | только T17 | применяется к HEAD |
| интеграция backend | config: wsMaxPayload 150→25 МБ (R-3) | только T17 | требует решения владельца |
| интеграция backend | prisma schema: model MediaObject + relation | только T17 | применяется к HEAD |
| интеграция backend | group-handlers:135, multi-device-handlers:83,552 | только T17 | применяется к HEAD |
| интеграция frontend | useFileUpload.ts (пайплайн: shouldStreamBySize/streamAttachmentEntry/enforceFrameBudget/buildEnvelope*) | только T17 | применяется к HEAD |
| интеграция frontend | MessageAttachment.tsx (useMediaUrl) | только T17 | применяется к HEAD |
| интеграция frontend | types/index.ts (mediaId?/mediaKey?/mediaIv?) | только T17 | применяется к HEAD |

## 3. Находки

### F-A · Ядро стабильно, двойная верификация
Все 5 файлов ядра побайтово идентичны в двух независимых источниках,
разнесённых на 8 дней (09.09 дерево → 17.09 карантин). Канал
финализирован к 9 сентября и после не менялся. Риск расхождения
источников — нулевой.

### F-B · Интеграционный слой живёт только в дереве task17
Карантин-механика подбирала только НЕтрекаемые файлы; правки трекаемых
файлов (helpers/server/config/schema/handlers/useFileUpload/types)
существовали лишь в рабочем дереве. Дерево task17 — единственный
выживший носитель этих правок. HEAD с 9 сентября ушёл далеко вперёд
(итерации 20–25: security, rules, env), поэтому правки применяются
вручную поверх текущего HEAD, а не копированием файлов.

### F-C · Утраченные правки трекаемых файлов — но есть исполняемая спецификация
Финальные версии file-processor.ts (isVoiceRecording/isVideoNoteRecording,
voice-passthrough) и compression.ts (videoNeedsCompression + ffmpeg-путь)
разработаны ПОСЛЕ 9 сентября и не попали ни в карантин (трекаемые),
ни в task17 (раньше). Однако `media-fixes.test.ts` полностью задаёт их
контракты: префикс `videonote-` для кружков, `voice-` для войсов
(без дефиса — не запись), гейт компрессии (webm >0.5 МБ → транскод из-за
iOS/VP8-VP9; mp4 в пределах капов — passthrough; превышение разрешения —
всегда транскод; нет метаданных — решение по size/type), войсы не
конвертируются в MP3. Реконструкция ≈ 3 небольших функции + вызовы —
0.5 дня, не блокер.

### F-D · Конфликт поколений тестов кружков
`lib/__tests__/media-waveform.test.ts` (старее): префикс `round-`,
экспорт `computeWaveformPeaks` из index. `lib/media/__tests__/media-fixes.test.ts`
(новее): префикс `videonote-`, хелперы в file-processor, `computeWaveform`
в waveform.ts — ровно та сигнатура, что в карантин-версии waveform.ts.
Рекомендация: поколение media-fixes — канон; media-waveform.test.ts
адаптировать (computeWaveformPeaks уже не существует как отдельный экспорт)
или поглотить его кейсы в media-fixes. Префикс на проводе: `videonote-`
(один стандарт, потомки рендерятся по нему как «кружок»).

### F-E · R-3 — ломающее изменение кадра
T17 config: `wsMaxPayload: 25 МБ` (HEAD: 150 МБ). Старые клиенты до
обновления не смогут слать inline-вложения >25 МБ (получат close 1009).
Пайплайн сам конвертирует всё >5 МБ в streaming, так что новые клиенты
не задевают кап. Требует явного подтверждения владельцем (вопрос §6.1).

### F-F · ffmpeg.wasm: 32 МБ в public/ + отсутствующие зависимости
Ядро vendored (офлайн, без CDN — правильно), но деплой-тар растёт на 32 МБ,
а `@ffmpeg/ffmpeg` + `@ffmpeg/util` не были в package.json ни одного
выжившего источника — добавить при интеграции (0.12.x). Деградация
спроектирована: таймауты 30с/120с, ошибка загрузки → отправка оригинала.

### F-G · Безопасность ядра — проверено, замечаний нет
- AES-256-GCM per-attachment, случайные key/IV, key только внутри
  Signal-конверта; GCM-тег верифицируется WebCrypto при расшифровке.
- backend: стриминг без буферизации, кап при потоке (110% declared),
  SHA-256 на лету, storageKey `/^[0-9a-f]{32}$/` до path-join,
  IDOR-матрица закрыта тестами (owner-only до линковки; участник не
  может перелинковать чужое; 404 без касания ФС на мусорные id).
- rate-limit: 30 up/мин по IP + Redis-бюджеты пользователя
  (10 об/мин, 500 МБ/ч, квота 1 ГБ) — те же счётчики, что у WS-пути.
- nit (не блокер): encryptForMediaUpload читает файл целиком в память
  (arrayBuffer) — при капе 100 МБ терпимо, стриминговое шифрование —
  задел (WebCrypto lacks streaming GCM; потребовало бы AES-GCM
  chunking вручную).

### F-H · CSP и маршруты
server.ts: `mediaSrc: ["'self'", "blob:"]` — обязательная часть,
без неё голосовые/видео не заиграют. Заголовки ответа непрозрачны
(x-media-sha256, content-disposition: attachment) — инъекций нет.

## 4. Порядок интеграции (предложение)

1. backend: схема+миграция → routes/services → helpers + 3 call-сайта →
   server.ts (регистрация, CSP) → media.integration.test.ts; ворота.
2. R-3: config wsMaxPayload 25 МБ (после §6.1) + тест на reject.
3. frontend: types → media-crypto/pipeline/resolver + services/media →
   useFileUpload + MessageAttachment (useMediaUrl); ворота.
4. реконструкция по media-fixes.test.ts: file-processor (детекция,
   voice-passthrough) + compression (videoNeedsCompression + ffmpeg.ts
   + public/ffmpeg + deps `@ffmpeg/*`); ворота.
5. кружочки UI: MessageInput (имя `videonote-<ts>.webm`) →
   MessageAttachment (круглый рендер); тесты media-fixes зелёные.
6. smoke + e2e-media-smoke.mjs (DAST-скрипт из карантина) прогон.

## 5. Оценка

Ядро+интеграция: 1–1.5 дня. Реконструкция F-C + кружки UI: 0.5 дня.
Итого этап 2: ~1.5–2 дня (как в оценке quarantine-review §5).

## 6. Открытые вопросы к владельцу

1. R-3: снизить WS-кадр 150 → 25 МБ? (ломает inline >25 МБ для
   старых клиентов до обновления; новые не задевают).
2. Префикс кружков `videonote-` как единый стандарт (F-D)?
3. Принять +32 МБ ffmpeg-core.wasm в деплой-тар (F-F)? Альтернатива —
   CDN без вендоринга, но теряется офлайн-гарантия.
