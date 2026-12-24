# Changelog

Формат версий — `MAJOR.MINOR.PATCH build N` (см. `VERSION` и RULES.md §11.1).
История до 1.0.0 build 1 велась в `worklog.md` (итерации #1–#29); здесь —
сводка по релизной линии.

## 1.3.0 build 27 — 2026-12-23

### Три фичи директивы владельца 2026-12-23

- **Identity Proof-of-Possession.** `POST /keys/pqxdh/publish` больше не
  принимает неподписанный ключевой материал: клиент доказывает владение
  identity-приватным ключом XEdDSA-подписью над детерминированным
  челленджем `zc-pop-v1|userId|deviceId|identityKeyPub|signedPreKeyPub`
  (UTF-8 pipe-конкатенация; `deviceId === null` → пустая строка).
  Серверная верификация — тот же libsignal-wasm-билд, что у клиента
  (`@getmaapp/signal-wasm` 0.109.1, `initSync` в Node): попутно
  проверяются подписи SPK и Kyber-prekeys (подпись над публичными байтами
  prekey). Ошибки — 403 с кодами `POP_MISSING` / `POP_INVALID` /
  `SPK_SIGNATURE_INVALID`. Детерминизм челленджа = statelessness: без
  nonce-таблиц и replay-окон; replay того же publish идемпотентен.
  Угроза (закрыта): зарегистрировать чужой identity-ключ и отравить
  TOFU/создать «чёрную дыру» шифрования. Полный контракт —
  `docs/lib/identity-pop-gv2-qr.md`.
- **GV2-приватные группы (Signal GroupsV2-style).** Pending-цикл
  приглашений (`participant.add` → `PENDING` → `accept`/`decline`),
  бан-листы (`participant.ban`/`unban`, модель `ChatBan`; бан
  проверяется на всех путях входа), трёхуровневый доступ
  (`attributesAccess`/`memberAddAccess`: `OWNER_ONLY`/
  `ADMIN_AND_OWNER`/`ALL_MEMBERS`; `inviteLinkAccess` + `DISABLED`),
  revoke/reset инвайт-ссылок (`DELETE /api/chats/:id/invite-link`,
  `POST .../reset`). **Контракт доставки:** все пути доставки фильтруют
  `status: 'ACTIVE'` — PENDING-участник не получает трафик группы.
  Миграция `20261223093237_add_gv2_private_groups`.
- **QR safety numbers.** Диалог safety number показывает QR
  (scannable-fingerprint, SVG) и умеет сканировать чужой камерой
  (BarcodeDetector + jsQR-фолбэк); успешная сверка →
  `markContactVerified` (перекрёстная верификация TOFU). Гочасы
  (qrcode-generator latin1, исключения `verifyScannableFingerprint`)
  зафиксированы в доке.

### Бюджет бандла: компенсация трёх фич

- Новые фичи добавили кода в initial-чанк; кап 204 KB сохранён
  компенсацией: `CallManager` переведён на lazy динамический импорт
  (внутри `CallContext` useEffect); `signal-qr.ts`, `gv2-commands.ts`,
  `Gv2AdminSections.tsx`, `PendingInviteBanner.tsx` — lazy-чанки.
  Итог: **203.8 KB ≤ 204** (гейт `scripts/check-bundle-budget.sh`).

### Тестирование и инфра

- Новые сигнатурные хелперы тестов (`api-test-helpers.ts`): publish с
  настоящими PoP/SPK-подписями; `KEYS_PUBLISH_RATE_LIMIT_MAX` —
  настраиваемый лимит для тестовых прогонов. Приёмочные E2EE-тесты
  (полный раундтрип через signal-wasm) обновлены под PoP-гейт.
- Backend 478/478, frontend 767/767 зелёные; lint/tsc/build обеих
  сторон; secrets/rules-гейты чисто (rules WARN 16 — только длинные
  файлы).
- Документация: `docs/lib/identity-pop-gv2-qr.md` (контракты всех трёх
  фич), README (Безопасность/API), CHANGELOG, worklog iter73.

### Гигиена репозитория (iter74, перед публикацией)

- SBOM вынесен из дерева в релиз-артефакты: `docs/sbom/` удалён, копии —
  в deploy-архиве, versions-сторе и на GitHub Release. Практика: SBOM
  генерируется при релизе и хранится рядом с артефактами, а не в git
  (safeguard.sh, docs.github.com).
- Сырые ZAP-отчёты трёх итераций (~0.7 МБ) вынесены из дерева: в репо
  остаются TRIAGE-доки, финальные артефакты iter71 — на GitHub Release.
- Удалены из дерева: `research/` (внутренние VLM-прогоны),
  `scripts/transfer/` (одноразовые миграционные воркфлоу iter70),
  одноразовые дизайн-скрипты `apply-b2*`/`apply-b3*`,
  `sync-download-showcase.py`, билд-артефакт
  `frontend/tsconfig.node.tsbuildinfo`.
- Абсолютные пути песочницы (`/home/z/my-project/...`) в setup.md,
  testing.md, pg-up.sh, start-targets.sh, dast-main.mjs заменены на
  относительные от корня репозитория.
- Итог: 783 файла / 6.0 МБ сырьца против
  812 файлов / 9.5 МБ до чистки (package-lock ×2, worklog,
  CHANGELOG и RULES остаются: лок-файлы коммитить предписывает npm,
  остальные — процессные документы проекта).
- Релизная автоматика (iter75): `workflows/release.yml` +
  `scripts/ci-release.sh` — GitHub Release по тегу (архивы github/deploy,
  SBOM обеих сторон через `npm sbom`, SHA256SUMS, заметки из CHANGELOG);
  публикация дерева — один корневой коммит напрямую по SSH, без локальной
  истории.

## 1.2.0 build 26 — 2026-12-22

### Реструктуризация: проект в корне репозитория

- **Проект вынесен из `zerochat-review/` в корень.** История сохранена
  (git subtree-split: 110 коммитов только по проекту, без песочных
  артефактов). CI (`ci.yml`) и CD (`deploy.yml`) переписаны под корневые
  пути (`working-directory: backend|frontend`, Docker-контекст `./`),
  починен сломанный `branches:`-фильтр пуш-триггера; релизные скрипты
  (`make-release.sh`, `collect-release-archives.sh`) переведены на
  корневой лэйаут (`HEAD` вместо `HEAD:zerochat-review`).
- **Новые ворота в CI:** `npm audit --audit-level=high` в обеих джобах —
  «0 уязвимостей» теперь блокирующее правило прогона, а не ручная
  проверка.
- ADR-0003 фиксирует решение о корневом лэйауте.

### Обновление зависимостей (декабрь 2026, директива «обнови всё»)

- **Всё до последних стабильных:** бэ — fastify 5.12.10 + @fastify/*
  минорная волна, ioredis 6.2.0, ws 8.23.4, sharp 0.35.6,
  rate-limiter-flexible 11.9.0, livekit-server-sdk 2.21.0, argon2 0.45.3;
  фе — react 19.3.1, radix-минорная волна, @tanstack/query 5.108 /
  router 1.171 / virtual 3.15, livekit-client 2.26.3, lucide-react 1.95,
  react-hook-form 7.94, zustand 5.1.1; тулинг — vite 8.4.5, vitest 5.1.2,
  eslint 10.17, typescript-eslint 8.77, jsdom 31, @types/node 26.6.12.
- **signal-wasm 0.6.6 → 0.109.1** (смена схемы версий пакета = трекинг
  libsignal v0.109.1; «Tahini session management», SPQR v1.7.0, stricter
  identity/pre-key validation). JS-API не менялся; вызовы `initSync`
  переведены на object-форму; контракты (X3DH/PQXDH/Kyber/SKDM) и
  acceptance-раундтрипы E2EE — зелёные на новой версии.
- **@ffmpeg/ffmpeg + @ffmpeg/util 0.12 → 0.13**, vendored-core перепиннован
  на `@ffmpeg/core@0.13.0` с sha256 от тарболла реестра (fetch-скрипт).
- **Prisma: обходной путь вместо даунгрейда.** Транзитивный `effect`
  (через `@prisma/config`) содержит ReDoS GHSA-7589-6fvf-x4pw (High) в
  версиях ≤3.22.0; npm предлагает «fix» даунгрейдом на prisma 6. Решение:
  override `effect: ^3.22.6` при prisma 7.10.1 (последний стабильный;
  8.x — пока только rc, пре-релизы не берём по §4.1). npm 11 блокирует
  install-скрипты — декларативный `allowScripts` в package.json одобряет
  @prisma/engines/prisma/argon2/esbuild (обходной путь npm 11).
- **npm audit: 0/0 бэ · 0/0 фе** (в бэ 3 high закрыл effect-override;
  в фе 3 moderate R-12 ушли с обновлением тулинга). Блокеры
  задокументированы: typescript 7 (typescript-eslint peer <6.1.0),
  prisma 8 (rc).
- **Вырезаны мёртвые зависимости бэка:** `@noble/post-quantum`,
  `libsodium-wrappers`, `tweetnacl` — нулевое использование после
  миграции крипты в signal-wasm (проверено grep по src/tests/scripts).
  `prom-client` 15.1.3 задепрекейчен в пользу `@prometheus-io/client`
  (другое семейство API, миграция — отдельной задачей; уязвимостей нет).

### Бюджет бандла: ленификация livekit-стека

- Обновление подняло initial JS до 205.0 KB (кап 204). Компенсирующие
  работы: `e2eeSupported` (чистая WebRTC-проба без livekit-импортов)
  вынесена в лёгкий модуль `lib/livekit/e2ee-support.ts`; класс
  `GroupCallManager` импортируется динамически в `connectToRoom` —
  весь livekit-стек (менеджер + оверлеи) выпал из initial-графа.
  Итог: **203.9 KB ≤ 204 KB**, кап не поднимался.

### DAST-инфра приведена к текущим контрактам кода

- Синтетические X25519-ключи в `dast-main.mjs`/`dast-followup.mjs`
  получили 0x05-префикс (строгая валидация iter67 резала random(33));
  пароли сида — гарантированная цифра (base-36 TS без цифр в ~7%
  прогонов ронял регистрацию); `start-server.sh` — режим
  `DAST_RATE_LIMITS=default` для фазы rate-limit (лимиты приложения:
  register 5/h, login 10/h, global 100/min); `e2e-media-smoke.mjs` —
  контракт после удаления REST `DELETE /media/:mediaId` (iter63);
  `gen-plan.mjs` цитирует reportTitle (двоеточия в YAML).
- **Прогоны:** main sweep 52 PASS / 10 INFO / 0 VULN · follow-up 15/15 ·
  rate-limit 3/3 · media e2e — все проверки. **ZAP 2.17 полный профиль:
  регрессий нет** — тот же верифицированный набор iter66 (High 1 = ЛС
  SQLi-эвристика, эмпирически перепроверено; Medium 1 = принятый риск
  CSP; Low 1 = ЛП), 0% 5xx. Триаж: `qa/zap/TRIAGE-iter70.md`, отчёты:
  `qa/zap/reports/iter70-verification/`.

### SBOM

- `docs/sbom/{backend,frontend}.cdx.json` перегенерированы
  (cyclonedx-npm 6.0.1) под новые lockfiles: бэ 537 / фе 588 компонентов,
  effect 3.22.6 (override зафиксирован), signal-wasm 0.109.1.

### Ворота

- бэ: tsc 0 · lint 0 · 442/442 unit+integration · system 38/38 ·
  acceptance 10/10 (E2EE signal-wasm 0.109.1) · smoke 5/5 · build OK
- фе: tsc 0 · lint 0 · 740/740 · build 17.2с · budget 203.9/204 KB
- npm audit 0/0 обе стороны (CI-ворота) · secrets-check OK ·
  rules-check FAIL 0 / WARN 9 (легаси §1.11) · DAST 70+ проверок 0 VULN ·
  ZAP: без регрессий против iter66

## 1.1.1 build 25 — 2026-10-30

### Security-харденинг для публичного развёртывания (ZAP iter65/66)

- **Security-заголовки фронтенда:** `securityHeadersPlugin` в
  `vite.config.ts` (dev + preview) и полный набор в `nginx.conf` /
  `nginx.conf.template` — CSP, `X-Content-Type-Options: nosniff`,
  `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`,
  `Permissions-Policy` (камера/микрофон/шеринг — только для себя, под
  звонки), COOP/CORP, HSTS. Набор синхронизирован между vite и nginx
  (с учётом ловушки наследования `add_header` в nginx).
- **CSP ужесточена:** из `connect-src` бэкенда и фронтенда убраны
  схемные источники `ws:`/`wss:` (разрешали WebSocket с любым хостом;
  same-origin покрывается `'self'` по CSP3), добавлен
  `worker-src 'self' blob:` (signal/ffmpeg-воркеры). Оставшийся
  `style-src 'unsafe-inline'` — принятый риск (Tailwind runtime-стили;
  script-src строго `'self'`), обоснование — в `qa/zap/TRIAGE-iter66.md`.
- **Refresh-cookie `SameSite=Lax` всегда** (ранее в production
  выставлялся `None`): деплой same-origin через nginx, кросс-сайтовой
  отправки cookie не существует — `Lax` дополнительно режет
  CSRF-поверхность.
- **Контракт 4xx на мусорных параметрах:** `GET /api/keys/pqxdh/bundle`
  и `POST /api/keys/pqxdh/publish` строго валидируют Signal deviceId
  (`/^\d{1,10}$/` + Int32) — раньше `999999999999999999999` валил
  Prisma-валидацию (HTTP 500), а `1.5`/`0x10` молча усекались.
  Фазз 104 проб: до — 1×500, после — 0. +12 регрессионных тестов.
- **Мёртвая REST-поверхность срезана (директива):** удалены
  `DELETE /chats/:chatId` (UI удаляет чаты через WS `chat.delete`,
  сервис общий) и `DELETE /auth/sessions` revoke-all (UI отзывает
  по одной через `/:sessionId`).
- **SPA-fallback больше не кормит сканеры шеллом:** пути с
  непродовыми расширениями (`.axd`, `.aspx`, `.php`, `.env` и др.)
  получают честный 404 вместо `index.html` (правило в vite-плагине и
  nginx) — закрыта «ELMAH Information Leak»-находка ZAP; добавлен
  реальный `robots.txt`.
- **DAST-инфраструктура версионируется:** `qa/zap/` — скрипты
  подъёма целей, сид, генератор плана ZAP Automation Framework,
  фаззер контракта 4xx и триажи. Верификационный прогон (полный
  профиль): High 0, 5xx-ответов 0%, Medium 1 (принятый риск),
  Low 1 + Info 5 — все с доказательствами в
  `qa/zap/reports/iter66-verification/`.

### Ворота

- бэ: tsc 0 · lint 0 · 356/356 (+12 security-контракт)
- фе: tsc 0 · lint 0 · 619/619 · build OK · budget 203.6/204 KB
- rules-check FAIL 0 / WARN 8 (легаси §1.11) · ub-gates зелёные

## 1.1.1 build 24 — 2026-09-23

### Папки, архивы и честное удаление чата (план 006, фаза A + директива)

- **Inline-переименование папки (006-3):** ПКМ по папке в FolderRail
  открывает лёгкий диалог (input + Сохранить) вместо полного окна
  управления; валидации пустого имени и >50 символов, фокус через ref
  (a11y), Enter = Сохранить, обновление рельсы мгновенно
  (`zerochat:folders-updated`).
- **Тост ошибки удаления чата (006-4):** неудачное удаление больше не
  проглатывается молча — `toast.error` с причиной; диалог подтверждения
  остаётся открытым, неудача не маскируется под успех. Тексты
  предупрежданий переписаны честно: «окончательно удалён у обоих
  участников — вместе со всей историей сообщений и вложениями».
- **Удаление чата — у обоих, окончательно, с вложениями (директива):**
  общий `services/chat-purge.ts` — одной транзакцией уходят сообщения,
  легаси-файлы, E2EE-медиа (строки), sender-keys, участники и сам чат;
  блобы и файлы с диска — best-effort после транзакции. WS-команда
  `chat.delete` и REST `DELETE /chats/:id` выровнены по правам
  (PRIVATE — любой участник; GROUP/CHANNEL — OWNER/ADMIN). Закрыта дыра
  `MediaObject.chat SetNull`: блобы больше не осиротеют до TTL-свипа.
- **Архивы чатов — теперь настоящие (директива «делай архивы»):** раньше
  `chat.archive`/`chat.unarchive` на сервере были заглушками, а
  оптимистичный апдэт не доходил до видимого списка — архив пропадал
  после F5. Теперь: пер-юзер флаг `ChatUser.isArchived` (миграция
  `add_chat_user_is_archived`, та же модель доверия, что у мьютов),
  флаг в `GET /chats`, маппинг в Chat, тройной апдэт кешей (context +
  query + coordinator) для archive/mute. Архив переживает перезагрузку,
  не виден другому участнику, разархивирование возвращает чат в список.
- **QR-комментарий (006-5):** протухшая строка о QR-плейсхолдере убрана
  из шапки SafetyNumberDialog.
- **Экспорт данных (P0-2, фаза B плана 006):** отложен директивой
  владельца.

Тесты: бэкенд +6 (chat-archive: пер-юзер изоляция/идемпотентность/
не-участник/getUserChats; chat-purge: полный purge с реальным блобом),
фронтенд +11 (inline-rename: 6, delete-toast: 5). Живой E2E 21/21:
`qa/scripts/iter59-folders-archive-delete.py` (папка→ПКМ→rename,
архив→F5, удаление у обоих live, БД и диск чисты).

## 1.1.1 build 23 — 2026-09-23

### Приватность (P0-аудит) + включение звонков LiveKit

- **Аудит настроек приватности (по запросу владельца):** инвентаризация
  «что есть / что надо» — две серверные настройки (`readReceipts`,
  `showOnlineStatus`) существовали, но не были подключены к UI и
  обходились REST-сериализаторами; полный gap-анализ (блокировки,
  удаление аккаунта, приватность поиска, видимость аватара, гранулярность
  last seen, typing, сессии в UI, экспорт) — в ответе владельцу и
  `docs/plans/README.md` (кандидаты плана 006).
- **P0-1. Тумблеры приватности теперь реально сохраняются:** клик по
  «Статус в сети» / «Отчёты о прочтении» шлёт `PATCH /api/users/me`
  (оптимистичный UI, откат + тост при ошибке); флаги гидратируются из
  auth-ответа (`/auth/login`, `/auth/register`, `/auth/me`) в настройки
  при каждом появлении сессии — сервер, а не localStorage, источник
  истины. Раньше тумблер менял только localStorage: WS-энфорсмент не
  видел выбор пользователя, на другом устройстве настройка сбрасывалась.
- **P0-2. REST больше не обходит скрытие присутствия:** общий хелпер
  `utils/presence-privacy.ts`; поиск пользователей, профиль
  `/users/:id`, список чатов, карточка чата, избранное и инфо группы
  отдают скрытому пользователю `status: offline` и `lastSeen: null`
  (WS-рассылка присутствия подавлялась и раньше — теперь и снимки REST
  не выдают «онлайн»/точное время визита).
- **P0-2b. Индикатор «печатает…» подавляется** для скрывших присутствие
  (семантика Telegram: скрытый статус скрывает и активность набора).
- **LiveKit split-brain фикс (1:1-звонки были сломаны):** WS-хендлеры
  звонков держали собственный реестр activeCalls, а роут
  `POST /api/calls/token` проверял общий `ws/call-registry.ts`, в
  который прод-код не писал — после ответа на звонок токен возвращал
  404 CALL_NOT_FOUND (интеграционный тест маскировал баг прямым
  сеянием реестра). Хендлеры переведены на общий реестр; мёртвый
  `call_ice`/SDP-релей удалён из протокола; `answer` в
  `CallAnswerPayload` опционален. Регрессионный системный тест
  (offer → токен 200 → end → 404).
- **E2EE групповых звонков был мёртв (найден живым E2E):** проба
  поддержки insertable streams проверяла
  `Object.getPrototypeOf(RTCRtpReceiver)` — это `Function.prototype`,
  а не прототип инстансов, поэтому `e2eeSupported()` возвращала false
  В ЛЮБОМ браузере, и групповые звонки всегда деградировали до
  незашифрованного медиа с предупреждением. Исправлено на
  `RTCRtpReceiver.prototype`; живой E2E подтверждает бейдж E2EE на
  обеих сторонах.
- **Баг локального превью у принимающего:** PiP-видео подключалось
  эффектом по `[callState]`, который срабатывал ДО завершения
  getUserMedia принимающей стороны — добавлен колбэк `onLocalStream`
  (стрим вешается на video в момент готовности).
- **Звонки из виртуальных чатов отключены:** кнопки звонка скрывались
  только для реальных чатов — из «виртуального» (до первого сообщения)
  чата звонок молча падал на серверной проверке общего чата.
- **Инфраструктура LiveKit доведена до рабочего состояния:** переменные
  `LIVEKIT_*` реально доезжают до контейнера backend (compose), блок
  добавлен в `.env.docker.example`, UDP-диапазон выровнен
  (50000-50100), README-DEPLOY: профиль называется `calls`,
  LIVEKIT_URL должен быть достижим из браузера; `deploy.sh
  --enable-calls [URL]` генерирует креды и поднимает SFU;
  `deploy/livekit.yaml` включён в релизный архив (монтирование больше
  не ломается); честная модель доверия в докблоке роута (E2EE у
  групп, 1:1 — DTLS-SRTP до SFU, арминг — отложенная задача).
- **Живой E2E (real SFU + два браузерных контекста):** регистрация →
  чат → 1:1 видеозвонок (ring → accept → оба connected, remote
  MediaStream 640x480 + таймер) → групповой звонок с E2EE-бейджем на
  обеих сторонах → скрытие статуса → «офлайн» у собеседника. 15
  скриншотов + VLM-ревью (дефектов UI нет).

### Дополнено при восстановлении линии (та же итерация, сессия 2026-09-23)

- **Удаление аккаунта (P0-1 аудита, GDPR Art. 17 / 152-ФЗ ст. 9):**
  `DELETE /api/users/me` с подтверждением паролем (rate-limit 5/мин,
  env `DELETE_ACCOUNT_RATE_LIMIT_MAX`). Транзакционный каскад
  (`services/account-deletion.ts`): профиль, устройства, Signal-ключи,
  refresh-токены, бэкап-коды, sync-события, pending-команды, папки,
  медиа (строки + блобы с диска), SKDM/MediaDelivery-хвосты без FK.
  Приватные 1:1 чаты удаляются целиком (локальные E2EE-копии остаются
  на устройствах); группы во владении — трансфер старейшему ADMIN
  (иначе старейшему участнику); пустые группы и персональные чаты —
  удаление; системный бот защищён (403). UI: вкладка «Аккаунт» —
  «опасная зона» (`AccountSettingsPanel`) с AlertDialog-подтверждением
  паролем, после каскада — полный локальный логаут.
- **Write-side lastSeen (P1-6):** при showOnlineStatus=false
  `users.lastSeen` не обновляется на WS connect/disconnect — БД не
  накапливает temporal-след скрытого пользователя (двухшаговый
  updateMany, без дополнительного чтения).
- **Лог-харднинг (P2-9):** `GET /users/me/devices` логирует только
  `deviceCount` — массив devices больше не попадает в pino.
- **Документы:** `docs/project/privacy-audit.md` — полный аудит
  настроек приватности (инвентаризация 14 механизмов, реестр данных
  по моделям, пробелы P0–P2 с роадмапом);
  `docs/project/livekit-tokens.md` — объяснение механики LiveKit-токенов
  (анатомия JWT, гранты, модель доверия SFU, включение env-кредами).
- **Тесты:** интеграционные `DELETE /users/me` (7: 401/400/каскад/
  трансфер/соло-группа/403-бот) + юнит presence-privacy (3). Живой
  E2E приватности 15/15 (`qa/scripts/iter56-e2e-privacy.py`).
- **Гигиена репо:** платформенный снапшот закоммитил 418 МБ pg-root +
  карантин — вычищено из трекинга, якорь `/quarantine-*/` в .gitignore
  (прецедент #22 §8.4).

## 1.1.1 build 22 — 2026-09-22

### Модераторы + зависимости (директива 2026-09-22)

- **Права MODERATOR (плоская модель, как в Telegram):** роль перестала
  быть формальной. Модератор/админ/владелец могут удалять ЛЮБЫЕ чужие
  сообщения в группе (кроме сообщений владельца — он неприкосновенен,
  как и при исключении из чата); модератор и админ получили право
  исключать обычных участников (`participant.remove`, ранее — только
  OWNER/ADMIN, а UI показывал кнопку вовсе только владельцу). Смена
  ролей по-прежнему прерогатива владельца.
- **E2EE-модерация delivered-сообщений:** сервер не хранит расшифрованные
  сообщения, поэтому право на удаление чужого проверяют получатели —
  сервер обогащает `command_event` полем `issuer.chatRole`
  (server-authoritative, только GROUP/CHANNEL; для офлайн-получателей
  сохраняется в metadata PendingCommand). Приёмная сторона
  (`ws-command-message-ops`) применяет: автор — можно; чужое — только с
  модерационной chatRole; `message.edit` чужого — всегда отказ.
- **БАГ-ФИКС (латентный, блокировал групповую модерацию):** `message.delete`
  и `message.edit` в группах уходили с `encrypt: true` и пустым
  `recipientId` — command bus кидал «Encryption requires recipientId», и
  «удалить для всех»/редактирование в группах не работали вовсе. Теперь
  E2EE-конверт используется только в приватных чатах, групповые команды —
  server-mediated (как изначально задумано).
- **IDOR-защита pending-удаления:** серверный DELETE теперь фильтрует по
  `chatId` из payload (строка из чужого чата не удаляется), а
  `canDeleteMessage` проверяет принадлежность строки чату.
- **UI:** контекстное меню чужого сообщения показывает «Удалить для всех»
  для модератора+; инлайн-подтверждение «Удалить сообщение участника?»;
  меню участника группы разделило права (смену ролей видит только
  владелец, исключение — по лестнице).
- **Зависимости (директива: только последние стабильные):** мажоры
  `vite` 8.3 (rolldown) + `@vitejs/plugin-react` 6.1; миноры по реестру
  (react 19.3, @tanstack, fastify 5.12.5, sharp 0.35.4,
  livekit-server-sdk 2.19.1, dotenv 18.0.2 и др.). prisma — 7.10.0
  (dist-tag latest указывает на 8.0.0-rc — пререлиз отклонён директивой).
- **Компенсация роста бандла после vite 8 (−20 KB gzip):** deep-импорты
  вместо баррелов в initial-графе (`@/queries/keys`, `@/lib/messages/db`,
  `@/components/sync/SyncInviteHandler` — rolldown не отсейивает
  неиспользуемые ре-экспорты так агрессивно, как rollup); ленивые
  call-оверлеи (гейт-компоненты монтируют lazy-чанки только в активном
  звонке). Рэтчет-кап бюджета ребейзнут 195 → 204 KB с полным
  обоснованием в check-bundle-budget.sh (пол 200.3–200.9 проверен на
  vite 7 с теми же зависимостями: 202.7 KB — рост вызван зависимостями,
  не сборщиком).
- **Тесты:** +14 бэк (модерационная лестница: pending-строки, IDOR,
  неприкосновенность OWNER, кик), +5 system E2E (живой сервер + WS
  command bus: ack, enriched chatRole в command_event, PERMISSION_DENIED
  для MEMBER, кик MEMBER, защита OWNER), +16 фронт (authority-проверка
  эхо delete/edit, видимость пунктов меню по ролям).

## 1.1.1 build 21 — 2026-09-22

### Клиентский кеш аватарок (директива 2026-09-22)

- **Кеш аватарок на клиенте:** отдельная IndexedDB-база
  `zerochat-avatar-cache` (`lib/avatar/avatar-cache.ts`), ключи
  `user:<id>` / `chat:<id>` — одна запись на сущность (последняя версия
  аватарки). Write-through на трёх чокпойнтах: ответ списка чатов
  (`chatService.getChats` — аватарки всех чатов и участников), живой
  `profile_update` (обновление/удаление), собственная аватарка (UserMenu).
  Read-fallback: список чатов, шапка чата, меню пользователя показывают
  последнюю известную аватарку, пока свежее поле отсутствует в ответе
  (тройная семантика: непустое → свежее; null/'' → явно нет; undefined →
  кеш). Кап 32 МиБ с вытеснением самых старых записей, in-memory memo
  для массовых рендеров.
- **Управление в настройках:** блок «Кеш аватарок» в Хранилище
  (Настройки → Хранилище) — размер (Intl ru-RU) + количество + кнопка
  «Очистить». Кеш эфемерный: восстанавливается автоматически из первых
  же ответов сервера, поэтому очистка без confirm-диалога. **Отдельно от
  хранилища вложений** (директива: не путать с медиа — другая БД, другой
  учёт, очистки не пересекаются).
- **Тесты:** 10 юнит-тестов кеша (roundtrip, удаление по null, отсев
  не-data:URI, идемпотентность записи, stats, clear, вытеснение по
  мини-капу, пакетный write-through списка чатов).
- **Документация:** rules-audit.md актуализирован до состояния итерации
  #55 (сводка комплайенса: все планы 002–005 закрыты, открытые пункты —
  только согласования владельца и среда); статусы планов в README
  сведены с фактом.

## 1.1.1 build 20 — 2026-09-21

### Аватарки, шифрование хранилища, отложенные сообщения (директива 2026-09-21)

- **Кастомные аватарки контактов:** `ContactRecord.customAvatar` — личная
  аватарка контакта с семантикой личного имени (видна только на этом
  устройстве, серверная аватарка продолжает синхронизироваться под ней
  через `profile_update`; `null` = сброс к серверной). AvatarField в
  ContactEditDialog (загрузка/сброс), разрешение `resolveContactAvatar`
  (custom || server) в ContactItem/ContactCard/виртуальном чате.
- **Шифрование аватарок на сервере (at-rest):** `User.avatar` /
  `Chat.avatar` хранятся в AES-256-GCM-конвертах `enc:v1:`
  (`services/avatar-at-rest.ts`, ключ ENCRYPTION_KEY + ENCRYPTION_SALT,
  тот же механизм, что у signatureKeyPriv). Дешифровка — только в
  аутентифицированных путях API (users/search/sessions/chat-списки/
  group-info/broadcast), damaged-значение деградирует в «нет аватара»;
  идемпотентный backfill легаси-строк на старте сервера.
- **Отложенные сообщения (ПКМ/долгое нажатие кнопки отправки):**
  клиент шифрует сообщение РОВНО как обычную отправку (double ratchet
  по устройствам / sender key + SKDM), сервер получает только шифротекст
  + sendAt, хранит в транзитной очереди `scheduled_messages` и в
  момент sendAt запускает штатную доставку (online + pending-offline +
  unread). Команды `message.schedule` / `message.schedule_cancel`
  (zod-контракты, права: участник; отмена — только автор), REST
  `GET /chats/:chatId/scheduled`, sweeper 15 c (unref, стоп на
  shutdown). UI: ScheduleSendDialog (datetime-local + пресеты
  «час/3 часа/завтра 9:00», границы 1 мин–30 дней), баббл с бейджем
  «Запланировано на …» и кнопкой отмены, локальная копия
  status='scheduled' + сверка с сервером при открытии чата
  (доставлено → sent, отменено с другого устройства → удалено).
  E2EE-расчёт: ракетирование однократное, out-of-order доставку
  получатели разбирают штатными skipped-message-keys.

## 1.1.1 build 19 — 2026-09-21

### UI: план 005, фаза F — Vision QA-полировка (план закрыт: A–F)

- **Тач-таргеты чипов настроек (находки VLM #49):** мьют-опции
  («1 час/8 часов/2 дня/Навсегда»), звук чата («Звук/Без звука»),
  DND («Выкл/1 час/8 часов/До утра») и сетка мелодий
  («Классика/Мягкий/Нарастающий») — `min-h-11 lg:min-h-10` (44px мобайл /
  40px десктоп, паттерн D4) + единый фокус-ринг
  (`focus-visible:border-ring ring-[3px] ring-ring/50`).
- **Видео-токены звонков (§6.2):** `--color-video-speaking/muted/warning`
  — фиксированные яркие акценты для всегда-чёрной поверхности экранов
  звонков (значения НЕ переопределяются в `.dark`). GroupCallOverlay:
  `bg-neutral-900` → `bg-black`, ринг говорящего `ring-green-400` →
  `ring-video-speaking`, MicOff `text-red-400` → `text-video-muted`,
  E2EE-бейдж `bg-green-500/20 text-green-300` → notice-паттерн
  `bg-video-speaking/10 text-video-speaking`, no-E2EE → video-warning
  (латентный баг: light-тема давала тёмный amber на чёрном); точка E2EE
  и кнопка приёма CallOverlay — на токены `success` (было green-500/600).
  Контраст (scripts/check-warning-contrast.py): speaking 9.2:1, бейдж
  8.4:1, muted-иконка 7.0:1, warning 13.3:1.
- **Б2-пропуски (сырые цвета вне оверлеев):** SettingsDialog
  (`text-green-600 dark:text-green-400` → `text-success`), FileSendDialog
  (sent-точка → `bg-success`), SyncProgress ×2 (→ `text-success`),
  AttachmentPreview (иконки типов: blue/purple/gray + hand-made dark-пары
  → notice-паттерн `bg-primary/10 text-primary` / `bg-muted
  text-muted-foreground`; тип различается иконкой — цвет декоративен,
  прецедент GroupMemberItem #52).
- **«Звук в этом чате» (усечение подзаголовка, VLM #49):** на мобайле
  чипы переносятся ПОД текст (`flex-col lg:flex-row gap-3`) —
  «Как в общих настройках» больше не теснится (подтверждено: 1 строка,
  не усечён).
- **Инфо-панель группы на мобайле была НЕДОСТИЖИМА** (хедер чата
  кликабелен только на десктопе, пункта меню нет): добавлен мобильный
  пункт «Информация о чате» (`chat.menu.infoChat`) + кнопка закрытия X
  в шапке панели (`rounded-xs`, без X оверлей на мобайле не закрыть).
- **Vision QA:** живой E2E на PROD-сборке (vite preview): десктоп 40px /
  мобайл 44px подтверждены computed-замерами, фокус-ринги, dark,
  мьют-цикл, X-закрытие, ре-стек; скриншот-дифы до/после (iter52 ↔
  iter53, 5 пар) + анимации видеозаписью (плавный fade-in, без
  глитчей); VLM ×4 батча — «ПОСЛЕ значительно лучше», дефектов нет.
- **ЭТАЛОН-урок:** dev-сервер Vite отдаёт утилиты `min-h-*` в порядке,
  где base (`min-h-11`) перебивает `lg:min-h-10` (в dist порядок
  верный) — тач-таргеты проверять только на PROD-сборке; логин
  существующего юзера из чистого браузера требует верификации устройства
  (E2E-прогоны — через свежую регистрацию).
- **Ворота:** rules-check 0/0 · фе lint 0 · tsc 0 · vitest 547/547 ·
  build 23с · bundle 191.6/195 КБ · бэ бит-в-бит build.18 (258/258,
  регрессий нет: падение registration-invite было артефактом QA-.env) ·
  audit 0/0.

## 1.1.1 build 18 — 2026-09-21

### UI: план 005, фаза E3 — i18n батч 7: остатки, allowlist → 0 (§6.4)

- **Allowlist → 0 (35 → 0, файл `eslint-i18n-allowlist.js` удалён).**
  Весь прод-код на словаре; правило `local/no-cyrillic-outside-dictionary`
  теперь покрывает всё, кроме `src/i18n/**` и тестов. Тесты исключены
  паттерном (`**/__tests__/**`, `**/*.test.*`), а не списком: RULES.md §6.4
  регулирует строки интерфейса, а тесты легитимно ассертят русские
  значения — словарные, Intl-вывод CLDR («19 сентября», «кБ») и тестовые
  данные; прод-код — без единого исключения.
- **22 прод-файла на словаре** (~210 строк): 12 чат-компонентов
  (ChatHeader + Special + parts, ChatListPage, ChatMessages, MessageBubble
  + Actions + System, ReactionPicker, GroupMemberItem,
  ChatNotificationSettings), 4 настройки (NotificationsSettingsPanel ×45,
  FolderManagementDialog, SafetyNumbersPanel, SafetyNumberDialog),
  MobileNavigation, offline-indicator, 3 роута (404, index, chat.$chatId),
  lib/media/device-storage.
- **+134 ключа в двух новых чанках** (§1.11-сплит, паттерн батча 5):
  `ru-features-chat.ts` (меню чата/сообщения/участников, реакции,
  уведомления чата, роли, опции мьюта — типизированные labelKey по
  образцу file-send-modes) и `ru-features-settings.ts` (панель
  уведомлений, safety numbers, папки, nav, офлайн, верификация) +
  `notFound.*` в ядро (404 рендерится без beforeLoad роутов — только
  ядро). Реюз по §6.2: common.*, access.voiceCall/videoCall (title+меню),
  chatList.unknownUser, sidebar.newChat, dialogs.groupInfo.leave*,
  messages.copied, mute.remaining.* (остатки DND/мьюта — единый формат).
- **Мьют-остатки без конкатенаций:** DND и замученные чаты считают
  остаток через словарные `mute.remaining.hours/minutes` + интерполяция
  («Включено ещё {time}», «ещё {time}»); счётчик участников шапки —
  tPlural (dialogs.membersCount) вместо массива pluralize.
- **formatStorageBytes → Intl** (§6.4, паттерн formatBytes батча 5):
  ручной массив «Б/кБ/МБ/ГБ/ТБ» → Intl.NumberFormat unit-лестница
  ru-RU («512 МБ», «1,5 ГБ» — тесты прошли без правок ожиданий).
- **Бонус-закрытия:** Б2-пропуски токенов — `text-orange-500` у «Покинуть
  группу» → destructive, иконки ролей purple-500/blue-500 → warning/
  primary/muted (роль продублирована текстом — a11y цел); F-кандидат
  «Скопировано!»/«Скопировано» унифицирован на messages.copied;
  мёртвый `hooks/use-theme.ts` удалён (0 импортёров, приложение на
  next-themes напрямую).
- **Живая E2E-верификация (6 прогонов, 27 скриншотов + VLM ×9):** меню
  чата/сообщения (6 пунктов своего баббла), инлайн-удаление («Удалить
  сообщение?», «Удалить для всех»), инфо-панель группы («Владелец»,
  «Участники (2)», меню ролей), цикл мьюта, панель уведомлений (14 строк
  живьём), «Отключённые чаты (1)», safety-диалог (noKey-ветка
  VLM-подтверждена), папки («Чаты в папке «QA Папка»»), 404, мобильная
  навигация, dark. VLM: «дефектов нет» ×9.
- **Ворота:** rules-check 0/0 · фе lint 0 · tsc 0 · vitest 547/547 ·
  build · bundle 191.6/195 КБ (фичи — в ленивых чанках, initial не
  изменился) · бэ бит-в-бит build.17 (258/258) · audit 0/0.

## 1.1.1 build 17 — 2026-09-21

### UI: план 005, фаза E2 — i18n батч 6: чат-хуки/сервисы + звонки (§6.4)

- **23 файла на словаре** (allowlist 60 → 35): hooks/chat ×6
  (chat-send-message, group-message-handler, use-chat-commands,
  ws-command-event, ws-favorites-message, ws-incoming-message),
  use-chat-mute, useGroupParticipants, useMessageActions, контексты
  звонков ×3 (CallContext, GroupCallContext, group-call-signaling),
  CallOverlay + GroupCallOverlay, lib (livekit ×2, websocket/reconnect),
  сервисы (calls, contacts, devices/api, user, notifications ×2).
  Секции ядра: `call.*` ×52 (экраны/статусы/токен), `ws.*` ×3,
  `notifications.*` ×10, `messages.*` ×21 — итого +91 ключ в ru-core;
  в фичах: `dialogs.groupInfo.*`-тосты участников ×6 + `mute.remaining.*`
  ×5.
- **Мёртвый код удалён** (0 импортёров, §1.7): services/favorites.ts,
  services/sync/ целиком (api/index/types) — REST-синк заменён
  WS-каналом, фичи работали через lib/sync.
- **F2-баг: тосты реконнекта не работали в боевом режиме.** USE_SHARED_
  WORKER=true — WS живёт в SharedWorker со своим циклом реконнекта, и
  события «reconnecting» никто не слушал: пользователь не видел ни
  «Переподключение…», ни «Подключение восстановлено». Проводка —
  ws-reconnect-toasts.ts (тихая первая попытка, один успех-тост после
  реального сбоя; прямой путь не дублируется). Живая верификация: kill
  бэка → тост на t+2s, рестарт → восстановление на t+9s.
- **Ключи-переносы features → core** (нужны eager-графу): `common.error`,
  `chatList.groupFallback` (group-message-handler),
  `dialogs.membersCount` (GroupCallOverlay — заодно исправлена грамматика
  «2 участников» → правильные формы one/few/many через tPlural).
- **Унификация API-фолбэков сервисов** (§6.2 один смысл = один ключ):
  идентичные карты HTTP-ошибок contacts/devices/user переведены на
  ключи ядра errors.* (401 → «Сессия истекла…» вместо «Не авторизован.»);
  retryAfter → интерполяция `errors.api.retryAfter`; системные сообщения
  группы — «Группа «X» создана» (кавычки-ёлочки вместо "…"),
  присоединение — интерполяцией.
- Верификация: eslint по области — 0 кириллических нарушений (было 173);
  VLM+E2E живьём: тост «Ошибка звонка / LiveKit не настроен на сервере»,
  «Ещё 1 д» (mute.remaining), сетка «Классика/Мягкий/Нарастающий»,
  перехват Notification body «Тестовое уведомление — всё работает»,
  «Попытка 2»/«Подключение восстановлено», «2 участника».

## 1.1.1 build 16 — 2026-09-21

### UI: план 005, фаза E1 — i18n батч 5: вложения (§6.4)

- **18 файлов вложений на словаре** (allowlist 78 → 60): Attachment* ×6
  (аудио/файл/картинка/превью/кружок/войс), FileSend\* ×3 (диалог + шаги
  select/preview), file-send-modes, DragDropOverlay, GalleryViewer,
  рекордеры ×2 (useVoiceRecorder, useVideoRecorder), upload-хуки ×3
  (useFileUpload, file-upload-processing, file-upload-send-paths),
  media-resolver. Секция `attachments.*` + `gallery.*` — 153 ключа
  (статусы, режимы, ошибки, запись, a11y-имена воспроизведения).
- **formatBytes → Intl** (§6.4 «числа — через Intl»): англ. «KB/Bytes» →
  русская локаль ru-RU «кБ/МБ/Б» с CLDR-единицами; единица «кБ»
  унифицирована с formatStorageBytes; заодно закрыт выход за пределы
  массива единиц для значений > 1 ТБ.
- **Конкатенации → интерполяция/плюрализация** (§6.4): «X не
  соответствуют режиму Y» → `{files} не соответствуют режиму «{mode}»`;
  «Отправлено файлов: N» → tPlural; «Отправить (N)» → sendWithCount;
  сообщения об ошибках записи камеры/микрофона — цельными ключами
  (denied/no-device/failed), не склейкой предложений.
- **Сплит словаря по §1.11**: ru-features.ts достиг 599 строк →
  ru-features-attachments.ts (168) + регистрация в register-features;
  тип Dictionary в ru.ts.
- Прочее: VisuallyHidden-заголовок галереи англ. → рус.; track-подпись
  «Субтитры недоступны», title «Скорость воспроизведения», aria
  «Позиция воспроизведения» — в словаре.

## 1.1.1 build 15 — 2026-09-21

### UI: план 005, фаза D — формы и диалоги (§6.2/§6.3)

- **D1 — FormField-примитив** (`ui/form-field.tsx`): Label htmlFor +
  контрол + ошибка `role="alert"` + hint (счётчики/требования, скрывается
  при ошибке). Применён на всех формах: AuthPage ×7 (логин/регистрация),
  NewChat, GroupCreate, GroupEdit, ProfileModal, ContactEdit,
  GroupChatInfo/add-participant, FileSend caption, DeviceVerification;
  поля с ошибкой помечаются `aria-invalid`. Raw-`<label>` остались только
  в radio-карточках (C1-паттерн).
- **D2 — токены диалогов**: ширины по типу (форма `sm:max-w-md` /
  просмотр `sm:max-w-lg` / список `sm:max-w-2xl`); **багфикс**: ContactsModal,
  FolderManagement, ForwardDialog — `max-w-*` без sm:-префикса перебивал
  мобильный `max-w-[calc(100%-2rem)]` через tailwind-merge → диалоги
  вплотную к краям телефона (теперь 16px поля, 343px @375). Футеры —
  `AlertDialogFooter` в 6 местах вместо самодельных div (confirm-dialog,
  DeleteChat, GroupChatInfo, Settings, chat-header-parts, Storage):
  Tab-порядок Отмена → Подтвердить, деструктивная — последняя, мобайл —
  col-reverse. Самописный модал добавления участника группы (fixed-div
  без focus-trap/Esc/роли) → настоящий Dialog-приматив. ForwardDialog:
  raw `<input>` → Input-примитив. SettingsCustomDialog: inline-стили
  800×600 → классы шкалы TW4, close-кнопка — единый фокус-паттерн, i18n.
- **D3 — состояния загрузки**: единообразно `Loader2 + текст + disabled`
  (ContactAdd, GroupChatInfo ×2, ContactEdit, DeleteChat — добавлены
  спиннеры/тексты); `mr-2` у иконок внутри Button/меню-итемов вычищен
  (~60 мест) — примитивы имеют `gap-2`, дубль давал двойной отступ.
- **D4 — CSS-респонсив вместо JS**: 344 стилевых `isMobile`-тернарника →
  CSS-варианты `lg:` (тач-таргеты 44/40px, размеры вложений, пункты
  контекст-меню, оверлеи звонков, навигация настроек, полноэкранные
  диалоги через `max-lg:`). Брейкпоинт 768 = кастомный `lg:` — строго
  согласован с `useIsMobile()` (находка: `md:`=640 давал бы гибрид на
  640–767: Sheet + десктоп-размеры). Структурные swap'ы (Sheet vs Dialog,
  тач-жесты) остались JS. textarea композера: JS-ресайз упрощён, кап — CSS.
- **Гигиена**: text-green-500 → text-success (GroupChatInfo, пропуск B2);
  «Отмена/Подтвердить» в chat-header-parts → словарь; +5 юнит-тестов
  FormField; allowlist +1 (тест). design.md — разделы D1–D4.

## 1.1.1 build 14 — 2026-09-21

### UI: план 005, фаза C — доступность (§6.3, WCAG 2.2 AA)

- **C1 — семантика интерактива**: все 12 `div[role=button]` конвертированы
  в нативные элементы или перestructурированы без вложенных интерактивов:
  строка контакта и строка поиска — настоящие `<button>` (дубли tab-stop в
  ContactItem устранены: было 3, стало 2 — аватар стал декоративным
  `aria-hidden`); ячейки сетки изображений и превью вложений — паттерн
  «кнопка-оверлей + кнопка-сиблинг»; карточки тем и строки папок —
  `label[htmlFor]` над sr-only radio (нативный одинарный выбор без
  ручного onKeyDown); дропзона отправки — `<button>` со скрытым input
  сиблингом; QuotePreview (цитата в баббле) — `<button>` с доступным
  именем; баннер закреплённого — кнопка-переход + кнопка-открепление.
- **C2 — доступные имена**: ~25 icon-only кнопок получили словарные
  `access.*` aria-label (send/attach/emoji были; добавлены: play/pause,
  download, голосовой/видеозвонок, поиск, действия с чатом/контактом/
  участником, глазки показать/скрыть пароль ×3 на auth, «...» меню,
  скачивания вложений всех типов, открепление, выбор папки); звезда
  избранного — текст, не только цвет; спиннеры загрузки диалогов —
  `role=status` + sr-only «Загрузка...» (NewChat, GroupCreate, MediaList).
- **C3 — клавиатура**: единый фокус-паттерн (`focus-visible:ring-[3px]
  ring-ring/50` + border) на всех конвертированных элементах и кастомных
  кнопках композера (запись/флип/эмодзи-сетка/пункты меню вложений);
  `:has()`-ринг на label-карточках radio; живой клавиатурный проход
  подтверждён (Tab/ArrowDown/Escape через CDP).
- **C4 — линт-гард**: eslint-plugin-jsx-a11y усилен strict-правилами в
  error (interactive-supports-focus, no-noninteractive-*, no-interactive-
  to-noninteractive-role) — прогон чистый.
- **Живой E2E + VLM** (RULES §2.4): вычислимый аудит 7 экранов (auth
  desktop/register, chatlist, newchat, chat, contacts, settings, mobile
  375) — все видимые кнопки именованы, `div[role=button]` = 0; ринги
  3px видны (VLM: «чёткие, достаточно заметные»); dark-контрасты OK;
  цитирование выделенного — регрессия пройдена (7 пунктов, QuotePreview
  в баббле = BUTTON); регрессионный юнит-тест ContactItem a11y (5 тестов).
- **Гигиена**: MediaGridCell выделен из MediaListDialog (§1.11: 501 → 454
  строки); QA-пользователи и .env вычищены.

## 1.1.1 build 13 — 2026-09-21

### Фича: система аватарок (профиль + группы)

- **Аватар = метаданные профиля, а не медиа**: сервер остаётся потоковым
  ретранслятором без хранилища — компактный инлайн data-URI (≤48 КБ после
  сжатия) живёт в существующих колонках `User.avatar` / `Chat.avatar`.
- **Валидация эшелонированная** (`avatar-validation.ts`): строгая форма
  data-URI, allow-list MIME (png/jpeg/webp/gif, БЕЗ SVG — вектор скриптов),
  канонический base64, лимит длины и **сниффинг магических байтов**
  декодированного блоба — переименованный экзешник или «PNG» с телом WebP
  не пройдёт. Интеграционные тесты: 11 сценариев (вкл. отказ внешним URL,
  SVG, лж-MIME, оверсайз) + 3 на групповые аватары.
- **Клиентский resize** (`lib/avatar/resize.ts`): выборка из EXIF, даунскейл
  до аватарных размеров, конвертация в WebP — 65 КБ PNG превращаются в ~10 КБ
  data-URI.
- **AvatarField** — переиспользуемый контрол загрузки (клик/Enter/Space →
  нативный пикер, оверлей-камера на hover/focus, кнопка удаления, i18n
  ошибок). Потребители: ProfileModal (профиль), GroupEditDialog и
  GroupChatCreateDialog (группы).
- **Живое распространение**: смена аватара летит партнёрам по чатам WS-
  событием `profile_update` (и на другие устройства автора) — патчит чаты,
  кэш пользователей IndexedDB и карточки контактов, инвалидирует запросы.
- **Отображение**: аватары в списке чатов, хедере чата, профилях, контактах,
  участниках групп, поиске, оверлеях звонков; fallback — инициалы/иконка.

### UI: план 005, фаза B — токены (§6.2)

- **Полная шкала радиусов** в `@theme` (`--radius-xs…--radius-2xl`) с
  зафиксированным правилом: full — аватары/иконки; xs — закрытие диалогов;
  sm — бейджи/пункты меню; md — инпуты/кнопки; lg — карточки/диалоги/
  поповеры/панели; xl/2xl — бабблы и композер. Приведены к правилу card,
  popover, select/context-menu контенты, кнопки, баннеры, плавающие панели
  (14 файлов); мёртвый `ui/sidebar` + `sidebar-core` (739 строк, ноль
  импортёров) удалены.
- **Цветовые токены**: добавлен `--color-warning` (+ тёмная пара +
  foreground-пара) для избранного и предупреждений; `--color-destructive`
  ужесточён до WCAG AA (5.6:1 light / 5.5:1 dark как текст; заливки — с
  `text-destructive-foreground`, в dark он тёмный). Убраны ВСЕ сырые
  red/yellow/amber/green/orange/gray-палитры из 20+ компонентов (звёзды,
  тосты, баннеры хранилища, боксы безопасности, статусы вложений, кнопки
  звонков, тумблеры настроек — теперь primary/muted-пары как у Checkbox).
  Контраст всех пар проверен скриптом (`scripts/check-warning-contrast.py`).
- **Магические px → spacing-шкала TW4** (95 замен): `w-[300px]`→`w-75`,
  `h-[200px]`→`h-50`, `h-[150px]`→`h-37.5`, `h-[70px]`→`h-17.5`, 44px
  тач-таргеты → `min-h-11` и т.д. — пиксель-в-пиксель, без визуальных
  сдвигов; `min-w-[8rem]` → `min-w-32`.
- **design.md формализован** (§6.1/§6.2 закрыты): таблица радиусов, правила
  цветовых пар, spacing-обязательства.

### Инфраструктура

- `useChatWebSocket.ts`: инлайн-дубликат profile_update-обработчика (68
  строк) заменён на экстракт `ws-profile-update.ts` — 529 → 466 строк
  (§1.11 WARN закрыт); +6 юнит-тестов на контракт (no-op референсная
  стабильность, null→undefined, серверные vs личные поля контакта).

## 1.1.1 build 12 — 2026-09-20

### UI: план 005, фаза A — унификация примитивов (§6.2 «один смысл = один компонент»)

- **9 примитивов → новое поколение**: button, input, avatar, card, checkbox,
  label, scroll-area, separator, context-menu переведены со старого
  forwardRef-стиля (displayName, условные классы) на актуальный shadcn-стиль
  (function-компоненты, `data-slot`, `React.ComponentProps`). API потребителей
  сохранён; в `src/components/ui/` осталась одна генерация примитивов.
- **alert-dialog: −215 строк самописки** — внутренняя копия Radix заменена на
  готовый `@radix-ui/react-alert-dialog` 1.1.23 (уже был в зависимостях).
  Фокус-ловушка, Esc, авто-фокус на «Отмена» при открытии — из коробки;
  стили приведены к dialog-эталону (граница, `sm:max-w-lg`, gap-4, 200мс).
- **Один фокус-паттерн на все контролы**: чекбокс и viewport скролл-области
  получили фокус-стиль нового поколения (`border-ring` + `ring-[3px]
  ring-ring/50`); из кнопок диалогов ушёл `ring-offset` — двойная обводка
  старого стиля больше не встречается нигде.
- **Контекстное меню**: хром поповера (bg-popover/border/shadow) перенесён в
  `ContextMenuContent` — новые меню по умолчанию выглядят как настоящие
  поповеры, оверрайды потребителей (прозрачные карточки реакций) работают
  как раньше; убрана лишняя вложенная обёртка ContextMenuContent в
  MessageBubbleActions (§6.2); отступ иконок — через `gap-2` примитива
  (дублирующий `mr-2` удалён).
- **Card**: актуальная структура (gap-6/py-6, CardAction, `[.border-b]:pb-6`);
  у AuthPage/DeviceVerification/SyncProgress убраны устаревшие pt/pb-оверрайды.
- **DeleteChatDialog**: ручная обёртка Portal+Overlay удалена (новый Content
  включает их сам — двойного оверлея больше нет); destructive-стиль Action
  перенесён в потребитель (дефолт Action теперь primary, как в shadcn).
- **Заголовки алерт-диалогов** выровнены влево, как у всех Dialog (ушло
  центрирование самописки) — единая типографика модальных окон.

Ворота: fe lint 0 · tsc 0 · vitest 519/519 · build · bundle 190.8/195 KB ·
audit 0; rules-check FAIL 0/WARN 0; backend не тронут (бит-в-бит build.11).
Vision QA (VLM, 7 батчей, 21 скриншот, desktop+mobile, light+dark):
фокус-ловушка AlertDialog подтверждена (Tab-цикл Отмена→Удалить→Отмена),
Esc закрывает, мобильный диалог 343px при вьюпорте 375px; единственная
системная заметка VLM («двойная обводка» сфокусированных кнопок) — это
эталонный фокус-паттерн shadcn v4 (border-ring + ring/50), теперь единый.

## 1.1.1 build 11 — 2026-09-20

### UI: поля ввода и кнопка отправки (директива «солидно, целостно, стабильно»)

- **Единый фокус-паттерн**: `Button` и `Input` переведены на паттерн нового
  поколения shadcn (`focus-visible:ring-[3px] ring-ring/50 border-ring`) —
  раньше в одном продукте были два поколения (двойная обводка кнопок,
  разный фокус полей). Зафиксировано в `design.md`.
- **Композер «пилюля»**: иконки скрепки/эмодзи/микрофона/отправки — единый
  `rounded-full` (аудит #44/#45 находил смесь 6px/16px/full в одном ряду).
- **aria-label** на всех иконочных кнопках композера (отправка, скрепка,
  эмодзи, микрофон, стоп/отмена записи, смена камеры) — безымянных
  кнопок больше нет (Radix Accessible Labels).
- **Токены вместо хардкода**: `text-red-500` → `text-destructive`,
  `text-green-500` → новый токен `--color-success` (green-700/green-400,
  контраст АА), `text-amber-500` → `text-primary`.
- **Контраст таймстемпов** исходящих: `primary-foreground/70` (3.3:1) →
  `/95` (4.5:1, WCAG 2.2 AA).
- **Tab-фокус на чатах списка**: видимый ring + подсветка (P1-6 аудита).
- **Поповер вложений**: sideOffset/collisionPadding — не перекрывает поле.
- **i18n**: композер целиком в словаре (+40 ключей composer.*), плейсхолдеры
  и «Нет подключения» больше не хардкод; allowlist −3 файла; англицизмы
  «Введите username» → «Введите имя пользователя»; плейсхолдер инвайта
  больше не упоминает deploy.sh.

### Фича: цитата выделенного фрагмента

Выделил текст в сообщении → ПКМ → **«Цитировать выделенное»** — в ответ
  цитируется только выделенный фрагмент, а не всё сообщение. Фрагмент
  передаётся в метаданных ответа (`metadata.replyTo.quotedText`) и
  отображается у получателя. Обрезка фрагмента 400 симв., выделение
  только внутри одного сообщения. Пункт появляется в меню только при
  непустом выделении.

### Резервные коды (P0-1/P0-3 аудита #44)

- **Модель** `BackupCode`: в БД только SHA-256 хеш; открытый текст
  показывается один раз; код одноразовый (usedAt); регенерация
  аннулирует все прежние. 8 кодов формата `XXXXX-XXXXX` (Crockford
  base32, 50 бит, без визуально двусмысленных символов).
- **Роуты**: генерация (только с верифицированного устройства), статус,
  верификация нового устройства кодом (блокировка перебора: 5 попыток
  → лок 15 мин, как у 6-значного кода).
- **UI**: Настройки → Безопасность — панель «Резервные коды» вместо
  заглушки «2FA (скоро)»; диалог показа с копированием/скачиванием.
  На экране верификации — фолбэк «Использовать резервный код» +
  человекочитаемое объяснение при «нет онлайн-устройств» (P0-3).
- **E2E проверено**: генерация 8/8 → логин с нового устройства →
  верификация кодом → повтор кода отклонён (400) → статус 7/8.

### P0-2: гонка Signal DB при регистрации

`clearAllSignalData()` (вызывается из `fullLogout()` при регистрации
  поверх живой сессии) больше не требует предварительного
  `initSignalDB()` — открывает БД сама. Раньше: сырая ошибка
  «Database not initialized», аккаунт не создавался.

### Инфра

- `npm run dev` бэкенда починен (dotenv@18 сменил CLI-синтаксис;
  `dotenv -e` обёртка убрана — server.ts и так грузит `dotenv/config`).
- Тесты: backend 222 → **232** (+10 бэкап-коды), frontend 509 → **519**
  (+8 цитирование, +2 P0-2). Словарь разбит на ru-features +
  ru-features-auth (§1.11). Initial JS 191.1/195 KB.

## 1.1.1 build 10 — 2026-09-20

### Контакты/синк — доделка (директива владельца)

- **ContactList**: поиск был мёртвым (searchQuery не фильтровал список) —
  теперь живой фильтр по имени/логину/заметкам без учёта регистра.
- **ContactAddDialog**: дебаунс был сломан (cleanup из onChange никогда
  не вызывался — каждый символ плодил не отменяемый запрос) — теперь
  useEffect-дебаунс + защита от гонок ответов.
- **Native confirm()/alert() ×6** (ContactCard, MediaListDialog,
  FolderContextMenu) → общий `ui/confirm-dialog.tsx` + тосты;
  мёртвая заглушка удаления в ContactsModal подключена к реальному
  удалению.
- **i18n батч 4**: контакты ×7 + синк ×3 (+114 ключей; SyncProgress/
  SyncInviteDialog русифицированы через словарь); allowlist 85 → 77.

### Сплит словаря (§10.2)

- `ru.ts` → `ru-core.ts` (eager-граф) + `ru-features.ts` (ленивые
  чанки роутов, регистрация `registerMessages()` в beforeLoad);
  t()/tPlural() синхронные. Initial JS: 197.4 → **191.0/195 KB**.

### Tailwind 3→4 — регрессии миграции закрыты

- Мёртвый `tailwind.config.js` (TW4 игнорировал без @config) молча
  унёс: кастомные брейкпоинты (sm 475/lg 768/xl 1024), ВСЕ анимации
  открытия/закрытия Radix-диалогов, safe-area-утилиты, классовый
  dark-вариант (34 dark:-утилиты следовали prefers-color-scheme —
  ручное переключение темы было сломано). Восстановлено в @theme/
  @custom-variant/@utility + tw-animate-css; глобальный
  `* { transition }` (анти-паттерн производительности) удалён.
- Английские строки примитивов локализованы (dialog/sheet Close,
  sidebar toggle, select placeholder).

### Зависимости (директива владельца)

- Миноры: lucide-react 1.47, react-hook-form 7.88, tailwind-merge 3.7,
  eslint/jsdom/postcss/typescript-eslint, zod 4.6.5, prisma 7.10,
  tsx, @types/react.
- Мажоры приняты: dotenv 18, vitest 5 (+coverage-v8) обе стороны.
- Мажоры отклонены с обоснованием: vite 8 (rolldown modulepreload
  тянет 14 чанков — 223 KB initial, ломает ленивую архитектуру),
  react-dom 19.3 (+28 KB минифицированного — ломает ракетку §10.2),
  typescript 7 (typescript-eslint hard-fail на 7.0). Prisma 8 — RC,
  не ставится (§4.1 стабильные).
- Чистка: `radix-ui` метапакет убран (progress.tsx на
  @radix-ui/react-progress), vite перенесён в devDependencies.

### План UI-рефакторинга

- `docs/plans/005-ui-refactoring.md`: полный аудит (два поколения
  shadcn-примитивов, шкала радиусов, магические размеры, a11y-пробелы)
  и фазы A–F — на решении владельца.

## 1.1.1 build 9 — 2026-09-19

### i18n §6.4 — батчи 3a/3b: сайдбар + диалоги чатов

- **Батч 3a (сайдбар)**: UserMenu, ProfileModal, ChatList, FolderRail,
  FolderContextMenu, MobileFolderTabs, Sidebar (+50 ключей).
- **Батч 3b (диалоги чатов)**: DeleteChatDialog, ForwardDialog,
  NewChatDialog, GroupEditDialog, GroupChatCreateDialog, GroupChatInfo,
  QuotePreview (+86 ключей `dialogs.*`/`common.*`/`media.attachment`);
  zod-сообщения формы группы из словаря; плюрализация участников и
  вложений через `tPlural()` (Intl.PluralRules); `pluralize()`-хелпер
  выпилен из GroupChatInfo. Allowlist 100 → 85 файлов, словарь 313 ключей.
- Инфраструктура релизов: витрина архивов дублируется в смонтированную
  файловую панель задачи (инцидент 2026-09-19 — архивы были невидимы
  владельцу после миграции платформы).

## 1.1.1 build 8 — 2026-09-19

Релиз-инфраструктура (код приложения не изменился — бит-в-бит как в
build 7, ворота зелёные по тождеству деревьев).

### Директива трёх архивов (протокол релизов v3)

- **`scripts/make-release.sh`**: на выходе РОВНО три архива —
  `versions-<v>.tar.gz` (три последние версии приложения, каждая полным
  §11-набором: github+deploy zips, SBOM, SHA256SUMS), `github-<v>.zip`
  (§11.3), `deploy-<v>.zip` (§11.2) + `SHA256SUMS.txt` (§11.4) рядом.
- **Локации**: витрины `download/` и `upload/` (плоско, верхний уровень,
  ровно три архива + суммы) и единственное хранилище
  `~/zerochat-release/<version>/` с ретеншном 3 последние версии
  (числовая сортировка по major.minor.patch+build — build.10 > build.9).
  Дублирующее хранилище `upload/zerochat-release/` ликвидировано.
- **Самоочистка витрин**: скрипт вычищает только опознанные собственные
  артефакты прошлых прогонов (маски имён), чужие файлы не трогает.
- **Удалены**: `scripts/collect-release-archives.sh` (коллектор
  bundle+source+deploy итераций — источник накопления ~2 ГБ бандлов,
  ADR-0002 п.1 отменён) и `scripts/sync-download-showcase.py`
  (6-зиповая витрина — superseded директивой трёх архивов).
- Доки синхронизированы: README (структура scripts/), runbook §8
  (протокол v3), security.md (протокол релизов), ADR-0002 (статус),
  docker-compose.yml (комментарий о runtime-трансформере).

## 1.1.1 build 7 — 2026-09-19

MINOR-паттерн внутри патч-линии: фронтенд — второй батч i18n (§6.4,
даты/присутствие/лента чата); бэкенд — стабильность WS-шатдауна и
детерминизация системных тестов (флаки-фиксы, рантайм-логика доставки
не изменилась).

### i18n §6.4 — батч 2: единый сервис дат + лента чата + присутствие

- **`src/lib/datetime/`** (новый): единая точка форматирования дат
  (§6.4 — компоненты больше не зовут `toLocale*` напрямую). Автотаймзоны
  (детект `Intl.resolvedOptions`, TTL-кэш 30 с, refresh по
  `visibilitychange`/`focus` — перелёт подхватывается без перезагрузки),
  кэш Intl-форматтеров (лимит 128), дневная математика в поясе просмотра
  (`isSameLocalDay`, `localDayKey`, `startOfLocalDay` — двухпроходная
  DST-коррекция), составные сценарии: `formatDaySeparator` (лента),
  `formatChatListTimestamp` (список чатов), `formatPresenceStatus`
  (единая лестница «был(а) в сети…»), `formatRelativeEventDate`
  (верификация устройств). Вход `Date | ISO | epoch-ms`. 26 тестов.
- **Миграция на сервис**: сепараторы ленты (`use-chat-list-items` —
  ключ дня в поясе просмотра, ISO-метка первого сообщения дня;
  `use-render-item`), `MessageBubble`/`MessageBubbleSystem` (форматтер
  больше не прокидывается пропом), `ChatList` (таймштампы),
  `ChatHeader` (присутствие + «Заглушен до …»), `GroupMemberItem`
  (присутствие; лестница унифицирована с шапкой чата), `DeviceItem`.
- **Русификация DeviceItem** (последний англ. островок в настройках
  устройств): «Verified»/«Not verified»/«Last active:»/«just now»/
  «N min. ago»/«(verified …)»/«Remove»/«Cancel» → словарь
  (`devices.*`, `presence.*`); статус устройства — та же лестница
  присутствия, дата верификации — `formatRelativeEventDate`.
- **`services/auth/api-request.ts`**: все сообщения ошибок (сессия,
  сеть, HTTP-коды, INVITE_REQUIRED) — через словарь `errors.*`.
- **Удалён мёртвый код**: Intl-форматтеры из `src/i18n/index.ts`
  (заменены сервисом дат), `src/lib/utils/date.ts` (+реэкспорты) —
  потребителей не осталось; тесты i18n обновлены.
- Словарь: +40 ключей (181 всего). Allowlist: −2 файла
  (`use-render-item.tsx`, `services/auth/api-request.ts`).

### Бэкенд — стабильность и детерминизация тестов

- **Graceful shutdown**: WS-сокеты закрываются ДО `fastify.close()`
  (`closeAllWebSocketConnections()`, код 1001) — прежде SIGTERM зависал
  при любом подключённом клиенте (`close()` бесконечно ждал
  upgraded-соединения); жёсткая граница выхода — 3 с. Продакшен-фикс:
  `docker stop` больше не полагается на SIGKILL-таймаут контейнера.
- **Флаки-фиксы `tests/system/privacy.test.ts`** (падал ~1 прогон из 5
  под нагрузкой): (1) гонка `beforeEach` — ожидание `handshake_ack`
  подвешивается сразу после каждого `open`, а не после открытия обоих
  сокетов (ack Боба, обслуженного раньше алисиного, терялся навсегда);
  (2) «зомби-сокет» — вместо фиксированных 400 мс тест ждёт
  presence-offline Боба (гарантия, что сервер вычистил его из manager;
  прежде сообщение «доставлялось» в мёртвый сокет и не персистилось);
  (3) ретри `ready` до фактического флаша (персист мог опаздывать
  за one-shot флашем); (4) `waitForMessage` — метки ожиданий в ошибке
  таймаута + fail-fast по закрытию сокета; (5) `spawnServer.kill()` бьёт
  по дереву процессов (detached-группа) — npx/tsx-сироты больше не
  копят соединения PG между прогонами.

## 1.1.1 build 6 — 2026-09-19

MINOR-паттерн внутри патч-линии: изменений сервера нет; фронтенд —
первый батч i18n-миграции (§6.4, план 004).

### i18n §6.4 — батч 1: словарь + гард + auth/настройки/хранилище

- **`src/i18n/`** (новый): типизированный словарь `ru.ts` (плоские
  точечные ключи, 141 ключ), `t()` с интерполяцией `{параметр}`,
  `tPlural()` на `Intl.PluralRules` (one/few/many), Intl-форматтеры
  дат (`formatTime`/`formatDateTime`/`formatDate`/`formatWeekday`,
  ru-RU); 15 юнит-тестов. react-i18next отклонён планом 004 (YAGNI).
- **Миграция батча 1**: AuthPage, DeviceVerification, zod-сообщения
  `schemas.ts` (вкл. англ. «Message cannot be empty» → словарь),
  SettingsDialog, SettingsNav, StorageSettingsPanel,
  StorageStatusBanner. Плюс точечные фиксы: бейдж «Current» →
  «Это устройство» (долг Vision QA #34), опечатка «Замущен» →
  «Заглушен» (ChatHeader), `alert()` в настройках → тост.
- **ESLint-гард**: `local/no-cyrillic-outside-dictionary`
  (AST-based — ловит \u-эскейпы, шаблонные литералы и JSX-текст,
  комментарии не трогает) + allowlist-ретеншн
  `eslint-i18n-allowlist.js`: 100 файлов / ~895 литералов остатка;
  список только сокращается (батчи 2+: чаты → контакты → синк).
- Подписи стопов ползунка квоты вычисляются из `QUOTA_STOP_BYTES`
  (раньше — дублировались хардкодом в разметке).
- Тосты «Отправить код через N секунд» получили полные формы
  множественного числа (раньше — сокращение «Nс»).

## 1.1.1 build 5 — 2026-09-19

Build-бамп: изменений рантайма нет — измерения, ворота и доставка
архивов (§10.1, §10.4, §11).

### Производительность — §10.1 Core Web Vitals: измерены и загнаны под ворота

- **`scripts/check-cwv-budget.sh`** (новый гейт, §10.4): холодная загрузка
  прод-сборки (vite preview) в выделенной agent-browser-сессии; метод —
  PerformanceObserver (buffered) для LCP/CLS + Event Timing API для INP,
  фиксированный профиль взаимодействий (поля логина + вкладки), sanity-
  проверка приземления профиля (гейт краснеет, если форма так и не стала
  интерактивной — защита от пустых нулей), cold-гигиена между прогонами
  (SW/кэши/куки/IDB очищаются, без close-цикла сессии).
- **Замеры (§10.3, две сессии подряд)**: LCP **196 / 344 ms** (бюджет
  2500), CLS **0** (бюджет 0.1), INP **< 16 ms** (бюджет 200 — ни одно
  взаимодействие не достигло 16-мс порога наблюдения Event Timing).
  Прямое следствие code-splitting-итерации build 4: стартовый payload
  189 KB → первый контентный paint за десятки миллисекунд.
- **Отступление задокументировано**: headless-контейнер — не «эталонное
  железо» (§10.1); числа — regression guard с ретеч-капами, полевые
  LCP/INP требуют RUM на реальных устройствах.
- **ci.yml**: frontend-джоба получила шаг «CWV budget» после bundle-
  budget (vite preview + agent-browser в рантомере).

### Релиз-доставка — плоская витрина download/ (директива владельца)

- `make-release.sh`: download/ — плоская витрина без подпапок: свежие
  архивы кладутся в корень, ретеншн трёх новейших, SHA256SUMS.txt
  перегенерируется под фактический набор; полные релизные наборы — как
  и прежде в `~/zerochat-release/<v>/` и `upload/zerochat-release/<v>/`.
- `collect-release-archives.sh`: снапшоты итераций больше не пишутся в
  download/ (было `download/zerochat-archives/`, 314 МБ дублей) — теперь
  `~/zerochat-archives/` + `upload/zerochat-archives/`.
- Текущее состояние витрины: `deploy-1.1.1+build.4.zip`,
  `github-1.1.1+build.4.zip`, `deploy-1.1.0+build.3.zip` + SHA256SUMS.

### Гейты

backend: lint 0 · tsc 0 · vitest 222/222 · build · audit 0/0 ×2;
frontend: lint 0 · tsc 0 · vitest 472/472 · build · bundle 189.0 < 195 ·
cwv LCP/CLS/INP OK ×2 прогона · audit 0/0 ×2; rules-check FAIL 0 / WARN 0.

## 1.1.1 build 4 — 2026-09-19

PATCH по §11.1: исправление сломанной прод-сборки (главный экран падал в
ErrorBoundary «Something went wrong» из-за эмуляции top-level await) +
достижение бюджета initial JS §10.2 впервые с начала проекта.

### Исправлено — прод-сборка падала на главном экране (P0)

- **Удалён `vite-plugin-top-level-await`** (prod + vitest конфиги, зависимость):
  его эмуляция TLA (`__tla`-промисы) ломала порядок инициализации
  статических cross-chunk импортов — Radix-обёртки получали ещё не
  инициализированный popper-scope (`TypeError: … is not a function` при
  открытии «/»). Dev-режим не задело (нативный TLA), поэтому баг жил
  незаметно с момента появления плагина. С `build.target: 'esnext'`
  браузеры исполняют TLA нативно — плагин больше не нужен; побочно
  главный чанк похудел вдвое (эмуляция раздувала бандл).
- `vite preview` получил прокси `/api` + `/ws` (зеркало dev-сервера) —
  прод-сборка теперь проверяема локально без nginx; найденный с его
  помощью прод-баг воспроизведён, изолирован на HEAD-билде и закрыт.
- Из `src/components/ui/*.tsx` убрана бессмысленная в Vite-SPA директива
  `"use client"` (RSC-маркер) — она же была источником шумных
  sourcemap-предупреждений на каждой сборке.

### Производительность — §10.2 Initial JS ≤ 200 KB gzip: 424.8 → 189.0 KB (−55%)

Замеры ДО/ПОСЛЕ по методике `scripts/check-bundle-budget.sh` (gzip-9 всех
`.js` из `dist/index.html`), §10.3 «цифры, не ощущения»:

| Шаг | Initial JS (gzip) |
|---|---|
| 1.1.0 build 3 (было) | 424.8 KB (отступление, ratchet 430) |
| − livekit-client → lazy (67.7% начального чанка) | 260.8 KB |
| − browser-image-compression → lazy | 254.3 KB* |
| − снятие tla-плагина (двойное раздувание) | 214.5 KB |
| − minify: terser (passes 2) | 207.0 KB |
| − zod → lazy-чанк валидаторов команд | **189.0 KB** |

\* промежуточные значения по методике vite-gzip; итог по методике скрипта.

- **livekit-client ленив**: `CallManager`/`GroupCallManager` грузят SDK
  (`import('livekit-client')`, кеширующий загрузчик) только при реальном
  звонке; конструкторы дёшевы, контексты продолжают импортировать классы
  статически. SDK-чанк (583 KB) никогда не входит в стартовый payload.
- **zod ленив** (~63 KB gzip — крупнейшая библиотека стартового пути):
  единственный startup-потребитель — `command-validators` — переведён в
  lazy-чанк через `loadCommandValidators()`; оба вызова в `command-bus`
  (`sendCommand`, retry) асинхронны — контракт не изменён; конструктор
  `CommandBus` warm-start'ит импорт, чтобы первая команда не платила
  задержкой.
- **browser-image-compression ленив**: грузится при первой отправке фото
  (canvas-fallback остаётся на месте).
- **terser** вместо esbuild-минификации (−5-7% gzip; `console.*`
  сохранены — рантайм-логи продуктовые).
- Ratchet CAP понижен 430 → 195 KB (только вниз, §10.4);
  `chunkSizeWarningLimit: 700` с комментарием про ленивый livekit-чанк.
- `use-devices`/`DeviceVerification`/роут-чанки остаются lazy (ничего
  нового в стартовый payload не вернулось).

### Зависимости (§4.1, перед релизом)

- Обновлены minor/patch: backend — fastify 5.12.5, @fastify/websocket
  11.3.1, prisma/@prisma/client 7.10.0, @noble/post-quantum 0.7.1,
  eslint 10.11.0, rate-limiter-flexible 11.2.1, @types/node 26.6.2;
  frontend — @tanstack-стек, @noble/hashes 2.4.0, @types/react 19.3.0,
  autoprefixer, testing-library. Мажоры (dotenv 18, @vitejs/plugin-react 6,
  @vitest/coverage-v8 5, prisma 8-rc) — пропущены, отдельное согласование.
- Добавлен devDep `terser` (минификация ради бюджета §10.2); удалён
  devDep `vite-plugin-top-level-await` (см. выше). `npm audit` 0/0 ×2.

### Тесты

- `command-bus.test.ts`: два теста переведены на `vi.waitFor` — ленивый
  zod-чанк резолвится за реальные тики загрузки модуля, а не один
  микротик (глобальные моки не менялись, порядок вызовов сохранён).
- Гейты: backend lint 0 · tsc 0 · vitest 222/222 · build · audit 0/0 ×2;
  frontend lint 0 · tsc 0 · vitest 472/472 · build 24.9с · budget 189.0
  < 195 · audit 0/0 ×2; rules-check FAIL 0 / WARN 0.
- Живой QA прод-сборки (vite preview + PG + backend): регистрация,
  верификация устройства, логин, системный чат, приватный E2EE-диалог
  (отправка/доставка ✓), инициация звонка (headless-микрофон отсутствует
  — ошибка обработана тостом), настройки, слайдер хранилища, mobile и
  dark-вьюпорты; консоль без ошибок. Vision QA (glm-5v): блокирующих
  находок нет; «This Device» — известный i18n-долг (план 004).

## 1.1.0 build 3 — 2026-09-19

MINOR по §11.1 (директива владельца: «MAJOR-бамп из-за удаления эндпоинта —
откатить на 1.1.0. Не такое сильное изменение»): новые фичи с сохранением
обратной совместимости. Удалённый `GET /api/storage/quota` был мёртвой
поверхностью (фронтендом не использовался — потребителей контракта не
было), потребительского breaking-изменения нет.

### Изменено — Медиа: сервер = транзитный релей (директива владельца)

- **Хранение медиа перенесено на девайсы**: сервер больше не является
  бессрочным складом вложений. Блоб (E2EE-шифртекст) живёт на сервере
  только до момента, когда **каждое активное устройство каждого участника
  чата** забрало свою копию — трекинг per-device в новой таблице
  `media_deliveries` (запись на response-finish успешного GET), после
  чего строка и файл удаляются автоматически.
- **TTL-страховка**: отправленные блобы — 30 дней (`MEDIA_TTL_DAYS`),
  брошенные загрузки (не посланы сообщением) — 24 часа
  (`MEDIA_UNLINKED_TTL_HOURS`); фоновый свипер (час + при старте) + чистка
  осиротевших `.tmp`.
- **Квоты — на девайсах** (было: серверная 1 ГБ): см. фичу ниже —
  настраиваемый ползунок 1 ГБ…∞. Остаточная 1 ГБ-граница на сервере —
  анти-абьюз буфер транзита (pending-сообщения + недоставленные блобы),
  освобождается автоматически после доставки.
- **Фон-префетч медиа**: каждое входящее вложение со `mediaId`
  захватывается в кэш девайса в фоне (последовательная очередь, без
  ретраев выпавших) — именно это делает multi-device рабочим после
  дропа блоба релеем.
- **Деградация 404/410**: «Медиа истекло на сервере и не сохранилось на
  этом устройстве» вместо сырой ошибки.
- **Инфра**: volume `media_relay` в compose (переживает пересборки,
  `/data/media`, non-root), переменные TTL в env-примерах; закрыт риск
  **R-4** (Lifecycle/GC медиа-объектов) из реестра security.md; ТЗ
  обновлён по директиве.

### Добавлено — Девайс = бессрочный склад с настраиваемой квотой (директива владельца 2026-09-19)

- **Ползунок хранилища в настройках** (вкладка «Хранилище»): от 1 ГБ до
  бесконечности с прогрессивным шагом (1→2→3→5→8→12→16→24→32→48→64→
  96→128→192→256→384→512 ГБ→1 ТБ→2 ТБ→∞). Квота — per-device, сохраняется
  локально; дефолт 1 ГБ.
- **Предупреждение → отказ** (вместо молчаливой LRU-очистки): при 80%
  квоты — оранжевая плашка «хранилище почти заполнено»; при 100% —
  красная «новые вложения не сохраняются», и новые вложения реально
  отказываются (префетч не скачивает с релея; ручное открытие показывает
  медиа в памяти без сохранения).
- **Тост отправителю по командной шине**: при отказе устройства
  получателя принять вложение автору уходит `media.delivery_refused` —
  тост «Получатель не сможет принять вложение: хранилище его устройства
  заполнено». Маршрутизация — только автору вложения (не всему чату),
  серверная проверка участия, rate-limit шины, дедупликация тостов.
- **Режим ∞**: потолок задаёт браузер; при QuotaExceeded от IndexedDB
  включается красная плашка и в этом режиме.
- **Persistent storage**: при старте запрашивается
  `navigator.storage.persist()` — защита «склада» от авто-выселения
  браузером; статус и потолок браузера видны в настройках.
- **Очистка хранилища**: кнопка в настройках (полная очистка кэша
  вложений девайса с подтверждением) — выход из красной плашки без
  поднятия квоты. Смена квоты синхронизируется между вкладками.

### Тесты

- Backend: +5 интеграционных на релей (полная доставка → дроп; частичная →
  хранение; TTL-свип; освобождение буфера; каскад delivery-строк),
  рерайт квота-сьюита; +5 на команду `media.delivery_refused`
  (участник/не-участник, адресная маршрутизация без утечки чату, права,
  wire-схема).
- Frontend: +3 на префетч (захват в кэш с реальным AES-GCM round-trip,
  дедуп, отсутствие retry-storm после 404); +12 на квоту девайса
  (лестница стопов, persistence, пороги давления, формат, допуск записей
  с резервом, QuotaExceeded → красный флаг); +3 на отказной путь префетча
  (нет скачивания, тост отправителю, self-delivery подавлен, ручное
  открытие при полном хранилище).

## 1.0.0 build 2 — 2026-09-19

Релиз infra/quality: закрытие L3-долга из ревью #29 и приведение релизной
линии к полному соответствию RULES.md §11. Изменений пользовательского
поведения нет — PATCH не поднимался, номер сборки вырос (§11.1).

### Infra / Quality

- **L3-долг закрыт полностью**: exactOptionalPropertyTypes на фронте
  (147 правок, без подавлений), строгая типизация signal-криптоядра
  (0 `any`, сняты все `@ts-nocheck`), декомпозиция всех 48 файлов
  >500 строк (бэкенд 13 + фронтенд 35; поведение перенесено дословно);
  rules-check: FAIL 0 / WARN 0.
- **§7.5**: базовые docker-образы запинены по digest (node:24-bookworm-slim,
  nginxinc/nginx-unprivileged:1.27-alpine).
- **Устойчивая установка**: `.npmrc` (legacy-peer-deps) в оба пакета —
  чинит `npm ci` в CI backend-job и обоих backend-Dockerfile (peer-разрешения
  lock-файла vs npm 11).
- **§11.2**: `deploy.sh` — интерактивный мастер с планом действий и
  подтверждением (безаргументный запуск и `--guide`) плюс тихий
  `--non-interactive` для CI; идемпотентность сохранена.
- **§11.3**: добавлены LICENSE (MIT) и README-DEPLOY.md (полное руководство
  развёртывания); битые ссылки на несуществующий docs/DEPLOYMENT.md
  заменены на README-DEPLOY.md.
- **§7.6**: SBOM CycloneDX 1.5 для обеих сторон —
  `docs/sbom/{backend,frontend}.cdx.json` (495 + 619 компонентов).
- **§11.2–11.4**: релизные архивы формата правил — `deploy-1.0.0+build.2.zip`
  (runtime-стек: собранные dist + runtime-Dockerfile'ы + compose + deploy.sh
  + README-DEPLOY.md + SBOM) и `github-1.0.0+build.2.zip` (исходники +
  LICENSE + CI-workflows + docs; после распаковки `git init && git add . &&
  git push`), суммы — SHA256SUMS.txt рядом; тег `v1.0.0-build.2`.

## 1.0.0 build 1 — 2026-09-18

Первый формально версифицированный релиз: E2EE-мессенджер ZeroChat-TS.

### Features

- **Аутентификация и сессии**: регистрация по инвайтам (open/invite/code),
  argon2id, JWT access + httpOnly refresh с ротацией и family-revocation,
  multi-device с верификацией по коду, rate limits, timing-safe dummy verify.
- **E2EE переписка (Signal Protocol)**: X3DH/PQXDH + Double Ratchet в
  signal-wasm (WASM), ML-KEM-1024 (post-quantum), SenderKey-группы,
  Sesame-управление сессиями, safety numbers, AES-GCM-обёртка ключей в покое.
- **E2EE медиа-канал**: стриминговая загрузка вложений (AES-256-GCM per
  attachment, ключи только в Signal-конверте), кружочки (videonote-) с
  progress ring, голосовые с waveform, ffmpeg-сжатие видео с деградацией,
  квота хранилища, IDOR-защита медиа-объектов.
- **Группы**: роли (owner/admin/member), присоединение по инвайт-коду с
  одобрением, история-доступ для новичков, участники/выход/удаление.
- **Звонки**: унифицированный движок 1:1 + групповых через LiveKit SFU с
  E2EE-медиа (SFrame-ключи через Signal-канал), 503-гейт без кредов —
  мессенджер работает без SFU.
- **Уведомления и мьюты**: per-chat мьюты (навсегда/до времени, приватные,
  ленивая очистка), стор уведомлений v2 с 10-гейтовым каскадом, 3
  синтезированные мелодии, панель настроек.
- **Privacy-флаги**: readReceipts/showOnlineStatus с серверным гейтингом
  (симметрия mark_read, presence-видимость), enriched-сессии устройств.
- **PWA**: service worker (scope-aware, /api никогда не кэшируется,
  network-first shell, версионированные кэши), manifest + иконки.
- **Прочее**: избранные чаты, папки, пины, реакции, ответы, пересылка,
  редактирование/удаление сообщений, поиск, галерея, экспорт чата,
  синхронизация multi-device, offline-очередь команд.

### Infra / Quality

- **CI/CD**: ci.yml (lint/tsc/unit/integration/system/acceptance/smoke/build
  на PG-сервисе; docker-job), deploy.yml (GHCR + SSH-деплой с health-wait).
- **Docker**: все 4 Dockerfile — multi-stage, non-root (node:24 / nginx-
  unprivileged:101), HEALTHCHECK; compose с опциональным LiveKit-профилем.
- **Качество (итерация #29, «проверка по RULES.md»)**: устранены все `any`
  (79) и все `@ts-nocheck` (7 файлов) — крипто-слой Signal полностью под
  строгой типизацией; исправлен скрытый баг `derivePQXDHSecret` (.slice на
  Promise) с регрессионным тестом; правила §7.5 закрыты в Docker.
- **Безопасность**: живой DAST-свейп (0 vuln), закрытие F-7/F-8/F-9,
  R-11-компенсации, SAST-эквиваленты (check-secrets), 0 уязвимостей npm
  audit, OWASP Top 10:2025 самоаудит в docs/project/security.md.

### Tests

- Backend: 215 (unit + integration + system + acceptance + smoke).
- Frontend: 449 (включая +2 регрессионных на derivePQXDHSecret).
