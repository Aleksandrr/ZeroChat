# ZeroChat — безопасный E2EE-мессенджер

ZeroChat — защищённый мессенджер со сквозным шифрованием (Signal Protocol с
пост-квантовым X3DH/Kyber), верификацией устройств, групповыми чатами,
медиа-вложениями и звонками WebRTC.

## Стек

| Компонент | Технологии |
|-----------|-----------|
| Backend   | Node.js 24, Fastify 5, Prisma 7 (PostgreSQL 16), JWT + ротация refresh-токенов, Argon2id |
| Frontend  | React 19, Vite, TanStack Router/Query, Zustand, Radix UI + Tailwind 4 |
| Крипто    | Signal Protocol (X3DH + Double Ratchet + Kyber PQXDH), signal-wasm 0.109 (libsignal v0.109) |
| Инфра     | docker compose (postgres + backend + nginx), deploy.sh, health/metrics |

## Быстрый старт (docker — рекомендуется)

```bash
./deploy.sh
```

Скрипт сам: сгенерирует секреты и **инвайт-код**, определит адреса доступа
(localhost + LAN-IP) и заполнит CORS/CSRF allowlist, соберёт и поднимет стек,
проверит здоровье и выведет итог — URL приложения и инвайт-код.

Или вручную:

```bash
cp .env.docker.example .env   # отредактировать секреты (openssl rand -hex 32)
docker compose up -d --build
# → http://localhost:8080
```

Подробности: ports, sub-path, HTTPS-прокси, ручной деплой без docker —
[docs/project/runbook.md](docs/project/runbook.md).

## Регистрация по инвайтам

По умолчанию **регистрация закрыта** — требуется инвайт-код.

```bash
./deploy.sh --invites        # показать режим и текущий код
./deploy.sh --rotate-invite  # сменить код (старый отмирает сразу)
./deploy.sh --set-origin https://chat.example.com   # домен в CORS-allowlist
```

Открыть свободную регистрацию: `REGISTRATION_MODE=open` в `.env`, затем
`docker compose up -d backend`. Фронтенд сам узнаёт режим через
`GET /api/auth/registration-status` и показывает поле кода только когда нужно.

## Разработка

```bash
cd backend  && npm ci && cp .env.example .env && npx prisma migrate dev
cd frontend && npm ci --legacy-peer-deps && npm run prepare:assets

npm run dev        # в каждой директории (backend :3001, frontend :3000)
```

`prepare:assets` (frontend) материализует бинарные ассеты, которых нет в
репозитории (ADR-0002 — лёгкий `.git`): скачивает pinned+sha256-верифицированное
ffmpeg-ядро (~31MB, только на этом шаге — в рантайме CDN не используется) и
декодирует PWA-иконки из b64-сайдкаров (`frontend/scripts/`).

Проверки (обе стороны): `npm run lint`, `npx tsc --noEmit`, `npm test`,
`npm run build`. Тестам бэкенда нужен PostgreSQL (см.
[docs/project/testing.md](docs/project/testing.md)).

Заметки по инструментарию:

- **npm 11 блокирует install-скрипты** (защита supply-chain). Нужные
  пакеты одобрены декларативно полем `allowScripts` в
  `backend/package.json` (@prisma/engines, prisma, argon2, esbuild) —
  отдельные `npm approve-scripts`/`npm rebuild` не требуются.
- **Prisma 7 + effect-override:** транзитивный `effect` ≤3.22.0 (через
  `@prisma/config`) содержит ReDoS GHSA-7589-6fvf-x4pw; вместо даунгрейда
  prisma в `overrides` запинен `effect: ^3.22.6`. Prisma 8 — пока rc и не
  берётся (§4.1).
- **DAST локально:** `cd backend && npm run dast:smoke` (61+ проверок по
  живому серверу) и ZAP-контур `qa/zap/` (start-targets → seed →
  gen-plan → run-zap).

## Переменные окружения

Полный список с комментариями — [`.env.docker.example`](.env.docker.example)
(docker) и [`backend/.env.example`](backend/.env.example) (ручной деплой).
Ключевые:

| Переменная | Назначение |
|------------|-----------|
| `DATABASE_URL` | PostgreSQL; в compose подставляется автоматически |
| `JWT_SECRET`, `ENCRYPTION_KEY`, `HMAC_SECRET`, `COOKIE_SECRET` | обязательны в проде, ≥32 симв. (fail-fast при старте) |
| `ENCRYPTION_SALT` | ровно 32 hex-символа (16 байт) |
| `FRONTEND_URL` | CORS/CSRF allowlist, **несколько origins через запятую**; deploy.sh заполняет автоматически; текущее значение — в `GET /api/health` → `cors.origins` |
| `REGISTRATION_MODE` | `invite` (дефолт) / `open` |
| `REGISTRATION_INVITE_CODE` | текущий инвайт-код (deploy.sh генерирует) |
| `TRUST_PROXY` | за nginx — `1` (корректные IP для rate-limit) |
| `FRONTEND_PORT` / `FRONTEND_BASE_PATH` | порт хоста / подкаталог |

## Безопасность

- Argon2id (12 раундов), блокировка после 5 неудачных входов, ротация refresh-токенов с детекцией утечки
- **Identity PoP** (1.3.0): publish Signal-ключей требует XEdDSA-подпись владения identity-ключом
  (`zc-pop-v1`-челлендж; 403 `POP_MISSING`/`POP_INVALID`/`SPK_SIGNATURE_INVALID`) — зарегистрировать чужой ключ нельзя
- Rate limiting (глобальный + auth-эндпоинты), CSP/Helmet, CSRF origin-check, ws maxPayload
- Приватный реестр уязвимостей и закрытые находки — [docs/project/security.md](docs/project/security.md)
- `npm audit` — 0 уязвимостей (backend и frontend); с build 26 — блокирующее ворота в CI (`npm audit --audit-level=high`)
- SAST/DAST: eslint-контракты + `scripts/check-secrets.sh`; DAST-свипы `backend/scripts/dast/` (0 VULN) и ZAP 2.17 полный профиль (триажи `qa/zap/TRIAGE-*.md`, регрессий против iter66 нет)
- Проверка секретов: `bash scripts/check-secrets.sh`

## Структура

```
zerochat/
├── backend/          Fastify API + WebSocket gateway + Prisma
├── frontend/         React SPA + SharedWorker WS + signal-wasm
├── docker-compose.yml           стек из исходников
├── Dockerfile.backend / Dockerfile.frontend           source-сборка
├── Dockerfile.*.runtime          образы из готовых dist (deploy-архив)
├── deploy.sh         секреты + инвайты + авто-origin + сборка + проверки
├── scripts/
│   ├── check-secrets.sh
│   └── make-release.sh   релиз: versions/github/deploy (директива трёх архивов)
├── qa/               ZAP-контур DAST: планы, сиды, триажи, отчёты
├── docs/             lib/ · project/ · plans/ · tz.md (карта RULES.md §5.1)
├── RULES.md          свод правил агента (как ведётся работа)
└── worklog.md        журнал работы (append-only)
```

## API

Аутентификация: `POST /api/auth/{register,login,refresh,logout}`,
`GET /api/auth/registration-status`, `GET /api/auth/me`, `DELETE /api/auth/sessions[/:id]`.
Чаты и сообщения: `/api/chats`, WebSocket-шлюз `/ws` (JWT при handshake).
Инвайт-ссылки групп: `DELETE /api/chats/:id/invite-link` (revoke),
`POST /api/chats/:id/invite-link/reset` (GV2, по правиле `inviteLinkAccess`).
Ключи Signal: `/api/keys/pqxdh/*` (publish — только с PoP-подписью). Health: `GET /api/health`
(включая `cors.origins` для диагностики CSRF/CORS).

## Лицензия

MIT — см. [LICENSE](LICENSE).
