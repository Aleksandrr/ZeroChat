# Ревью карантина: восстановленная параллельная линия (recovered-parallel-work)

> Итерация #22, 2026-09-17. Объект — 94 файла (32 МБ), восстановленные
> асинхронным ресторером из снапшота 2026-09-11 ~17:00 и помещённые в
> карантин в итерации #20. Линия никогда не была в коммитах/архивах;
> написана поверх состояния ~Task 14. Двойная архивная копия:
> `zerochat-recovered-parallel-work-*.tar.gz` (обе локации архивов).

## 1. Что это за линия

Несохранённая разработка 2026-09-04..11, шедшая параллельно основной.
Судя по `DEPLOY-CHANGES.md` (его же changelog), линия включала: миграцию
звонков P2P → LiveKit SFU (с последующим объединением 1:1 + групп в один
движок), E2EE-медиа-канал вложений (аудит-рекомендация P1-2), серверную
нормализацию имён (P1-1), пер-аккаунтный login-троттлинг (P2), уведомления
+ мьюты чатов, приватные флаги (readReceipts/showOnlineStatus), PWA-ассеты,
DAST-набор, CI-воркфлоу, фикс само-дедлока writeQueue.

## 2. Инвентаризация по модулям

| Модуль | Файлы | Объём | Поколение |
|---|---|---|---|
| LiveKit-звонки (унифицированные) | backend: routes/calls.ts, ws/call-group-registry.ts, ws/handler/handlers/call-group-handlers.ts; frontend: lib/livekit/ (GroupCallManager, e2ee-keys, call-key-transport, group-call-utils), contexts/GroupCallContext.tsx, components/chat/GroupCallOverlay.tsx; tests: system/group-call.test.ts, lib/__tests__/group-call-utils, lib/livekit/__tests__ ×2 | ~2400 строк | финальное |
| LiveKit-звонки (1:1-эра) | backend: services/livekit.ts, ws/call-registry.ts; frontend: services/calls.ts, lib/webrtc/__tests__/CallManager.test.ts; tests: routes/__tests__/calls.integration.test.ts, services/__tests__/livekit.test.ts | ~1100 строк | **превзойдено** унифицированным |
| E2EE-медиа канал | backend: routes/media.ts, services/media.ts, миграция media_objects; frontend: lib/media v2 (media-crypto, attachment-pipeline, media-resolver, ffmpeg, waveform), services/media.ts; tests: media.integration, media-crypto/attachment-pipeline/media-resolver/media-fixes, media-waveform | ~1400 строк | финальное |
| Уведомления + мьюты | frontend: services/notifications/ (6 файлов), stores/notification-settings-store.ts, hooks/use-chat-mute.ts, hooks/chat/useChatNotificationControls.ts, components ChatNotificationSettings.tsx + NotificationsSettingsPanel.tsx; backend: миграции chat_user_mute ×3; test: notifications, sound, chat-mute | ~1300 строк | смешанное (см. §5) |
| Приватные флаги + сессии | миграция privacy_flags, tests/system/privacy.test.ts, components/settings/SessionsPanel.tsx + test | ~600 строк | финальное |
| Security-утилиты | utils/sanitize.ts, utils/login-guard.ts, utils/logger.ts + тесты ×2 | ~330 строк | финальное |
| DAST | backend/scripts/dast/ (7 файлов: main 61 чек, followup 15, ratelimit, e2e-media-smoke, run/start) | ~1000 строк | финальное |
| CI | .github/workflows/ci.yml, deploy.yml | ~250 строк | финальное |
| Инфра деплоя | docker-compose.deploy.yml, deploy/env.example, deploy/livekit.yaml, .env.example, Dockerfile ×2, .dockerignore ×2, nginx.conf, DEPLOY.md, README-DEPLOY.md | ~700 строк | **превзойдено** стеком Task 19 (кроме livekit.yaml/env) |
| PWA | manifest.json, иконки ×3, favicon.svg | ~90 КБ | финальное |
| Фикс дедлока | lib/__tests__/db-writequeue-deadlock.test.ts (регресс-тесты; сам фикс в db.ts, в карантине отсутствует) | ~150 строк | финальное |
| Доки | security-risk-register.md, livekit-migration.md, DEPLOY-CHANGES.md | ~500 строк | историческая ценность |
| Прочее | lib/app-env.ts (sub-path резолвер), lib/uuid.ts (дубль HEAD lib/utils/uuid.ts), scripts/collect-release-archives.sh (до ADR-0002) | ~200 строк | разное |

## 3. Главные находки

### F1 · P0: в HEAD жив само-дедлок writeQueue — карантин содержит лекарство

`withWriteQueue` (frontend `lib/messages/db.ts`) — нереентерабельный
мьютекс на цепочке промисов. `pinMessage`, `unpinMessage`,
`updateMessageContent`, `updateMessageReply` берут очередь и ВНУТРИ зовут
`overwriteMessage`, который берёт её снова → вложенное ожидание очереди,
которая освободится только после завершения внешней операции. Итог в
текущем HEAD: каждый пин/анпин/правка/ответ — гарантированный таймаут 5 с,
`command_event`-обработчик падает ДО инвалидации запросов, UI протухает
(запись прилетает позже, после `finally` внешней обёртки).

Карантин содержит: регресс-тесты `db-writequeue-deadlock.test.ts` и дизайн
фикса — внутренние обёртки зовут свободную от очереди `putMessageDirect`,
публичный `overwriteMessage` остаётся с очередью. Сам фикс — ~20 строк в
`db.ts` + перенос 4 call-сайтов. **Рекомендация: черри-пик немедленно,
вне зависимости от судьбы остальных модулей.**

### F2 · В карантине смешаны два поколения звонков

| Признак | 1:1-эра (2026-09-04, livekit-migration.md) | Унифицированная (финал) |
|---|---|---|
| Роут | `POST /api/calls/token` | `POST /api/calls/livekit/token` + `GET .../active` |
| Комната | `call_<callId>` | `groupcall_<chatId>` |
| Гейт | реестр звонков (участник) | membership в чате (Prisma) |
| Identity | `userId__deviceId` | `userId` (см. F8-1) |
| Файлы | services/livekit.ts, call-registry.ts, services/calls.ts, CallManager.test.ts, calls.integration.test.ts, livekit.test.ts | routes/calls.ts, call-group-registry.ts, call-group-handlers.ts, вся lib/livekit, GroupCallContext/Overlay |

Финальное состояние — унифицированное. Файлы 1:1-эры интегрировать не
нужно; оставить в карантине как референс (в живой код не переносить).
Тесты 1:1-эры (`calls.integration.test.ts` бьёт в старый роут,
`livekit.test.ts` тестирует превзойдённый сервис) при интеграции заменить
на тесты унифицированных роутов (образец — `group-call.test.ts` §REST).

### F3 · Внутренние нестыковки (след волн ресторера)

1. `hooks/use-chat-mute.ts` импортирует `isChatEffectivelyMuted` из
   `@/services/notifications` — такого экспорта в карантинной
   `notifications.ts` нет (там `isChatMuted`). Волновая рассинхронизация;
   при интеграции привести к одному API.
2. Три миграции `add_chat_user_mute`: `20260906000000` и `20260907120000`
   идентичны (колонки `chat_users.isMuted/mutedUntil`) — их пара не
   применима вместе (вторая упадёт: колонка уже есть).
   `20260910120000` — финальный дизайн: отдельная таблица
   `chat_user_mutes` (одна строка на user+chat, FK CASCADE, уникальный
   индекс). `chat-mute.test.ts` при этом написан под колонки v1.
   **Решение при интеграции: оставить только таблицу**, тест переписать,
   `getChats`-конвертацию и хук подключить к таблице.
3. `chat-mute.test.ts` импортирует `executeCommand('chat.mute', ...)` —
   поддержки `chat.mute/chat.unmute` в `command-handlers.ts` HEAD нет
   (сам файл хендлера в карантине отсутствует — дыра, см. F4).

### F4 · Дыры фрагмента (чего в карантине НЕТ, но фичам нужно)

Backend: `schema.prisma`-модели (MediaObject, ChatUserMute, флаги User);
`config.livekit`-секция; `ws/types.ts` CallGroup*-типы; диспатч
`call_group_*` в `handler/handlers/index.ts`; регистрация роутов
calls/media в `server.ts` + `ensureMediaStorage()`; `chat.mute/unmute` в
command-handlers; PATCH `/users/me` флагов приватности + обогащённый
sessions-API (`getUserSessions/revokeSession`); гейтинг presence и
read-status флагами; npm-скрипты `test:unit/integration/system/acceptance/smoke`
(есть ли — проверить на месте).

Frontend: поля `mediaId/mediaKey/mediaIv` в `Attachment`/`WSAttachment`;
`Chat.isMuted/mutedUntil` + конвертация getChats; экспорты
`arrayBufferToBase64/establishedSessions` из SignalContext; подключение
`callEvent`→`dispatchCallKeyEvent` и `notifyForIncomingMessage` в
обработчиках сообщений; монтаж панелей в SettingsDialog; вызовы
GroupCallOverlay/кнопки звонка в UI; встраивание пайплайна в
`useFileUpload/useAttachments`; deps: `livekit-client`,
`@ffmpeg/ffmpeg`, `@ffmpeg/util` (+ `livekit-server-sdk` на бэкенд).

Инфра: livekit-сервис в docker-compose (в карантинном compose его нет —
он был в source-варианте), volume для `uploads/media`, LIVEKIT_* в
`.env.docker.example` и deploy.sh (генерация ключа по образцу инвайт-кода).

### F5 · Что в HEAD уже готово под карантинные зависимости

`config.security.maxLoginAttempts/lockoutDuration` (login-guard готов к
употреблению), `config.fileRateLimits` + `checkFileRateLimit`
(message-validation), `services/storage-quota.checkQuotaBeforeSend`,
`tests/helpers/server` (spawnServer/registerUser/api/publishDummyKeys),
экспорт `buildServer`, `lib/messages/attachments` + `lib/utils/file-logger`
(media-resolver готов), `chatService.getPreKeyBundle/getRecipientDevices`,
WS-контекст `send/subscribe/sendMultiDeviceMessage/sendGroupMessage`,
`lib/messages/db.getRecentMessages`. Это заметно снижает стоимость
интеграции относительно «писать с нуля».

### F6 · Устаревшее (в код не переносить)

Коллектор (до-ADR-0002, «архивы в git» — протокол, который мы закрыли в
итерации #21); `docker-compose.deploy.yml` (старее invite/auto-origin/
BASE_PATH стека Task 19); `frontend/nginx.conf` (HEAD имеет
BASE_PATH-шаблон); Dockerfile'ы и .dockerignore (у HEAD пары
source/runtime); `DEPLOY.md`/`README-DEPLOY.md` (замена — runbook.md);
`.env.example` (замена — .env.docker.example + LIVEKIT_* поверх);
`lib/uuid.ts` (дубль `lib/utils/uuid.ts`); P2P `CallContext.tsx`/
`CallOverlay.tsx` в HEAD подлежат ЗАМЕНЕ групповыми версиями.

### F7 · Архивная копия карантина была неполной — 6 файлов

Tar `zerochat-recovered-parallel-work-20260917.tar.gz` (создан 13:18)
не содержит 6 файлов `frontend/src/lib/livekit/` — они были закарантинены
позже, после якорного фикса `.gitignore` (инцидент «невидимого livekit/»
итерации #20). **Исправлено в этой итерации: tar пересобран, двойная
локация, SHA256SUMS обновлён.** Дополнительно в tar добавлены 14
скриншотов живой верификации линии (group-call/livekit/media, пользователи
carol/dave/eva) из `download/screenshots/` — визуальное доказательство
работоспособности фич. Итог: 108 файлов (94 код + 14 скриншотов).

### F8 · Замечания безопасности по коду (к учёту при интеграции)

1. **Identity без суффикса устройства** (унифицированный routes/calls.ts):
   LiveKit разъединяет одинаковые identity — два устройства одного юзера
   в одном звонке будут выкидывать друг друга. 1:1-эра это решала
   (`userId__deviceId`). При интеграции вернуть суффикс.
2. `call-group-handlers.ts` пишет `console.log` — заменить на
   карантинный же `utils/logger.ts` (pino).
3. DELETE `/api/media/:id` без собственного rate-limit бакета (POST/GET
   имеют) — добавить по образцу.
4. Риск-регистр R-6 (mysql2/fast-uri «принято») устарел: в HEAD audit 0/0
   через overrides — при слиянии реестра в security.md пометить закрытым.
5. Позитив: стриминг с жёсткими кэпами и 10% толерансом, tmp+rename,
   очистка при ошибке; IDOR-безопасный доступ (owner-или-участник,
   first-wins линк, unguessable cuid); токены LiveKit с минимальными
   grants (без roomCreate/Admin/Record, TTL 2ч, canUpdateOwnMetadata
   false); SENDER_MISMATCH без закрытия сокета; login-guard одинаков для
   существующих/несуществующих логинов; sanitize: NFKC + вырезание
   control/zero-width/bidi/угловых скобок.

### F9 · Прочее

- 12 пустых директорий-«скорлупок» в рабочем дереве после карантина
  (`.github/workflows`, `deploy/`, `backend/scripts/dast`,
  `frontend/public/{ffmpeg,icons}`, пять `__tests__`) — очищены в этой
  итерации (были источником путаницы с gitignore).
- `app-env.ts` — центральный резолвер эндпоинтов с поддержкой sub-path;
  HEAD решает это иначе (VITE_* + BASE_PATH в шаблоне nginx). Интеграция
  опциональна, как рефактор консистентности.

## 4. Классификация

**A. Черри-пик немедленно** (независимо от остального):
`db-writequeue-deadlock.test.ts` + порт фикса `putMessageDirect`;
`utils/sanitize.ts` + `login-guard.ts` + `logger.ts` с их тестами и
call-сайтами (register, PATCH /users/me, создание групп, WS-переименование,
login-роуты, замена console.log в WS-инфраструктуре).

**B. Интегрировать как фичи** (по этапам, см. §5): E2EE-медиа канал;
унифицированные LiveKit-звонки; уведомления+мьюты (после сведения дизайна
к таблице); приватные флаги+сессии; DAST-набор; CI-воркфлоу (состыкуется
с планом 003); PWA-ассеты.

**C. Не переносить** (остаётся в карантине как референс): всё 1:1-эра
звонков; коллектор; compose.deploy/nginx/Dockerfile'ы/.dockerignore/
DEPLOY.md/README-DEPLOY.md; .env.example; lib/uuid.ts; миграционные
дубли chat_user_mute ×2.

## 5. Рекомендуемый порядок интеграции

| Этап | Содержимое | Оценка | Комментарий |
|---|---|---|---|
| 0 | Фикс дедлока + регресс-тесты | 0,5 дн | ✅ ВЫПОЛНЕНО (итерация #23): putMessageDirect + 5 call-сайтов, 4 регресс-теста, фронт 354/354 |
| 1 | Security-утилиты (sanitize/login-guard/logger) + call-сайты + слияние риск-реестра в security.md | 0,5–1 дн | ✅ ВЫПОЛНЕНО (итерация #23): 4 call-сайта sanitize, login-guard в /login, pino в WS-инфре, реестр слит со сверкой по HEAD (F-2/F-5/F-6 переведены в ОТКРЫТО) |
| 2 | E2EE-медиа канал (полный стек + пайплайн вложений + WS-линк + volume) | 1,5–2 дн | закрытие R-3; снижение лимита кадра до 25 МБ — согласовать |
| 3 | LiveKit-звонки унифицированные (+identity-фикс, compose+livekit.yaml+env, deploy.sh-генерация ключа) | 2–3 дн | замена P2P CallContext/Overlay |
| 4 | Уведомления + мьюты (сведение к таблице) | 1–1,5 дн | согласовать дизайн мьюта |
| 5 | Приватные флаги + SessionsPanel | 0,5–1 дн | |
| 6 | DAST + CI | 0,5 дн | стык с планом 003 |
| 7 | PWA + app-env (опционально) | 0,5 дн | |

Итого ~6–9 рабочих дней полной интеграции; этапы 0–1 — безусловный
выигрыш. Каждый этап закрывается воротами §2.2 (lint/tsc/vitest/build ×
2 стороны + audit + smoke) и записью в реестр рисков при расширении
поверхности атаки.

## 6. Открытые вопросы к владельцу

1. ~~Утвердить этапы 0–1~~ — утверждены и выполнены (итерация #23).
2. Дизайн мьюта: таблица `chat_user_mutes` (финал линии) — подтвердить.
3. Снижение WS-лимита кадра 150 → 25 МБ вместе с медиа-каналом (R-3) —
   подтвердить (ломает передачу больших inline-вложений старыми клиентами
   до обновления).
4. Модель доверия SFU (медиа терминируется на livekit-server, E2EE —
   опционально через SFrame, см. livekit-migration.md) — подтвердить
   осознанно; это задокументированное отличие от P2P.
5. Очередность против планов 002/003 (типизация сигнального слоя vs
   релиз-протокол+CI): этап 6 здесь пересекается с 003.

## 7. Судьба карантина

Карантин сохраняется до полной интеграции этапов 0–6 (источник
эталонного кода и тестов); архивная копия — полная (94/94, исправлена в
этой итерации). После интеграции всех переносимых модулей директорию
можно расформировать, оставив tar в вечном хранении (вне retention).
