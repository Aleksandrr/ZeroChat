# ZeroChat — Руководство по развёртыванию (README-DEPLOY)

> Полная инструкция по деплою стека ZeroChat: docker-путь (рекомендуемый),
> ручной путь без docker, переменные окружения, эксплуатация и
> диагностика. Соответствует RULES.md §11.2.

## 1. Что разворачивается

Стек из трёх контейнеров (docker compose):

| Сервис    | Образ                              | Назначение                                                        |
|-----------|------------------------------------|-------------------------------------------------------------------|
| postgres  | postgres:16-alpine                 | БД, том `pgdata` (данные переживают пересборки и `--down`)        |
| backend   | собирается из `Dockerfile.backend` | Fastify + Prisma, миграции накатываются при старте, plain Node ESM |
| frontend  | собирается из `Dockerfile.frontend`| nginx (unprivileged, UID 101), раздаёт SPA и проксирует `/api`, `/ws` |

Оба образа — multi-stage, non-root, с HEALTHCHECK; базовые образы запинены
по digest (RULES.md §7.5). Опционально подключается LiveKit-профиль для
групповых звонков (см. §7).

## 2. Быстрый старт (docker)

Требования: docker с plugin'ом `docker compose`, openssl. Порт по умолчанию
8080 (смените `FRONTEND_PORT`, если занят: `ss -ltn | grep 8080`).

```bash
./deploy.sh
```

Скрипт — пошаговый мастер (RULES.md §11.2): проверяет окружение, создаёт
`.env` из `.env.docker.example`, генерирует все секреты (6 × `openssl rand`)
и инвайт-код, определяет CORS-origins (localhost + 127.0.0.1 + все LAN-IP),
показывает план действий и запрашивает подтверждение, затем собирает и
поднимает стек, ждёт healthcheck, чистит кэши и печатает итоговую сводку.
Повторный запуск идемпотентен — данные БД не затрагиваются.

Режимы:

| Команда                          | Действие                                        |
|----------------------------------|-------------------------------------------------|
| `./deploy.sh`                    | мастер: план + подтверждение + деплой           |
| `./deploy.sh --guide`            | то же (явный синоним безаргументного запуска)   |
| `./deploy.sh --non-interactive`  | тихий авто-режим для CI/скриптов (без вопросов) |
| `./deploy.sh --down`             | остановить стек (данные БД сохраняются)         |
| `./deploy.sh --logs` / `--status`| логи / статус контейнеров                       |
| `./deploy.sh --clean` / `--purge`| очистка кэшей / агрессивная очистка             |
| `./deploy.sh --invites`          | показать режим регистрации и текущий код        |
| `./deploy.sh --rotate-invite`    | новый инвайт-код (старый гаснет сразу)          |
| `./deploy.sh --set-origin URL`   | добавить origin в CORS/CSRF-allowlist           |

После подъёма: откройте `http://localhost:8080` (или LAN-IP из вывода),
зарегистрируйтесь по инвайт-коду из итоговой сводки.

## 3. Ручной путь (без docker)

Backend:

```bash
cd backend
npm ci --omit=dev
cp .env.example .env        # заполнить DATABASE_URL и 5 секретов
npx prisma migrate deploy
node dist/server.js         # dist/ собирается npm run build (tsc)
```

Frontend: собрать SPA (`npm ci && npm run build` в `frontend/`) и отдать
`frontend/dist/` любым статик-сервером, проксируя `/api` и `/ws` на
`backend:3001` (шаблон nginx приложен: `frontend/nginx.conf.template`).
Бандл адресуется к same-origin `/api`/`/ws` — при ручной сборке передайте
`VITE_API_URL=/api VITE_WS_URL=/ws`.

## 4. Переменные окружения

Обязательные в проде (fail-fast при старте, минимум 32 символа):
`JWT_SECRET`, `ENCRYPTION_KEY`, `COOKIE_SECRET` —
`openssl rand -hex 32`; `ENCRYPTION_SALT` — ровно 32 hex-символа,
`openssl rand -hex 16`. `HEALTH_DETAILED_KEY` — ключ гейта
`/api/health/detailed` (без него эндпоинт отвечает 404, fail-closed).
(`HMAC_SECRET` больше не требуется: клиентский HMAC-флоу подписи запросов
удалён — секрет зашивался в бандл фронта и не давал защиты; см.
`docs/lib/ws-auth-and-x3dh-trust.md`.)

Основные параметры: `POSTGRES_*` (креды БД), `FRONTEND_PORT` (хост-порт,
по умолчанию 8080), `FRONTEND_URL` (CORS/CSRF-allowlist через запятую;
`deploy.sh` заполняет автоматически, публичные домены добавляйте через
`--set-origin`), `REGISTRATION_MODE` (`invite` — по умолчанию, `open` —
свободная регистрация), `REGISTRATION_INVITE_CODE`,
`JWT_EXPIRES_IN` / `REFRESH_TOKEN_EXPIRES_IN` (ротация refresh-токенов),
`LOG_LEVEL`, `TRUST_PROXY` (за реверс-прокси), `REDIS_URL` (опционально),
`FRONTEND_BASE_PATH` (sub-path, требует пересборки фронтенда с тем же
`VITE_BASE_PATH`).

Полный список с комментариями — `.env.docker.example` (docker-путь) и
`backend/.env.example` (ручной путь), актуальный CORS-allowlist сервера —
`GET /api/health` (поле `cors.origins`).

## 5. Проверка здоровья

- `GET /api/health` — публичный (для LB и deploy.sh): статус, БД, origins.
- `GET /api/health/detailed` — heap/CPU/latency; только с заголовком
  `X-Health-Key: <HEALTH_DETAILED_KEY>`; без ключа — 404.
- `docker compose ps` — HEALTHCHECK обоих образов; `./deploy.sh --logs`.

## 6. Безопасность при развёртывании

- Регистрация по умолчанию закрыта (invite-only) — код печатает deploy.sh.
- Все секреты генерируются локально, не хранятся в git и архивах
  (RULES.md §7.4, проверяется `scripts/check-secrets.sh` в CI).
- Секреты `.env` не логируются; `--rotate-invite` и `--set-origin`
  применяются перезапуском только backend.
- Перед публичным доменом: HTTPS-реверс-прокси + `TRUST_PROXY=1` +
  добавление домена в `FRONTEND_URL` (`--set-origin https://…`).

## 7. Опционально: LiveKit (звонки: 1:1 и группы)

Звонки идут через LiveKit SFU. Без кредов мессенджер работает
обычным образом — звонки отключаются (API-гейт 503). Для включения:

1. Сгенерируйте пару ключей: `openssl rand -hex 16` (дважды — key и secret).
2. Пропишите `LIVEKIT_API_KEY` / `LIVEKIT_API_SECRET` в `.env`
   (те же значения подставятся в контейнер livekit — дублировать не нужно).
3. Задайте `LIVEKIT_URL` — адрес, ДОСТИЖИМЫЙ ИЗ БРАУЗЕРА:
   `ws://<host-ip>:7880` для LAN-дева, `wss://livekit.example.com` за
   HTTPS-реверс-прокси (иначе mixed-content заблокирует соединение).
4. `docker compose --profile calls up -d` — профиль называется `calls`.

Групповые звонки шифруются E2EE (SFrame-ключи через Signal-канал — SFU
видит только шифротрафик). Медиа 1:1-звонков пока терминируется на SFU
(DTLS-SRTP клиент↔SFU) — см. честную модель доверия в
`docs/livekit-migration.md`. TURN для restrictive-сетей включается в
`deploy/livekit.yaml` (секция `turn:`, требует TLS-домен).

## 8. Известные ограничения

- **Медиа-релей**: сервер — транзит, не хранилище (директива владельца
  2026-09-19). Вложение доступно с сервера, пока все устройства участников
  не забрали его (авто-удаление) или не истечёт TTL — 30 дней для
  отправленных, 24 часа для брошенных загрузок (`MEDIA_TTL_DAYS` /
  `MEDIA_UNLINKED_TTL_HOURS`). Долговременное хранение — кэш девайса
  (IndexedDB, 500 МБ LRU, авто-очистка); устройство, не заходившее дольше
  TTL, увидит «Медиа истекло» для незакэшированных вложений.
- Sub-path (`/zerochat/`) требует пересборки фронтенда: asset-URL
  запекаются при сборке (`VITE_BASE_PATH`).
- TURN-релей для звонков за NAT настраивается в `deploy/livekit.yaml`
  (секция `turn:`; переменные `VITE_TURN_*` устарели и не используются).
- Ротация `HEALTH_DETAILED_KEY` — правка `.env` + рестарт (ключ читается
  на каждый запрос, но env-кэш процесса обновляет только рестарт).
