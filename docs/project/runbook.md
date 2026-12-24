# Развёртывание ZeroChat

Охватывает: docker-деплой (рекомендуемый путь), настройку origins
(CORS/CSRF), регистрацию по инвайтам, sub-path и HTTPS, ручной деплой без
docker, диагностику типовых проблем.

---

## 1. Docker-деплой (рекомендуется)

### 1.1 Из deploy-архива (готовые артефакты)

```bash
tar xzf zerochat-<stamp>-<sha>-deploy.tar.gz
cd zerochat-deploy
./deploy.sh
```

Архив содержит скомпилированный `backend/dist` (plain Node ESM — tsx не
нужен), собранный фронтенд и runtime-Dockerfile'ы. Скрипт:

1. создаёт `.env` из `.env.docker.example`, генерирует 5 секретов;
2. переводит регистрацию в режим **по инвайтам** и генерирует код
   `XXXX-XXXX-XXXX`;
3. определяет адреса доступа (localhost, 127.0.0.1, все LAN-IP) и
   заполняет `FRONTEND_URL` (CORS/CSRF allowlist); при интерактивном
   запуске предлагает ввести внешний домен;
4. поднимает стек `docker compose up -d --build`;
5. проверяет здоровье и печатает URL + инвайт-код + актуальный allowlist
   (из `/api/health` → `cors.origins` — «опрос сервера»).

### 1.2 Из исходников

```bash
git clone <repo> && cd zerochat
cp .env.docker.example .env      # deploy.sh всё доделает сам
./deploy.sh
```

`docker-compose.yml` собирает образы из TypeScript: backend → `tsc` (NodeNext,
plain `node dist/server.js`), frontend → `vite build` с same-origin `/api` и
`/ws` (nginx проксирует на backend).

### 1.3 Порт фронтенда

`FRONTEND_PORT` в `.env` (по умолчанию 8080). Занятость проверяется
deploy.sh'ом автоматически (`ss -ltn`); рекомендация при конфликте — 8090.

---

## 2. Origins: CORS и CSRF

Бэкенд допускает **несколько origins** — `FRONTEND_URL` принимает список
через запятую:

```env
FRONTEND_URL=http://localhost:8080,http://192.168.1.20:8080,https://chat.example.com
```

- Каждому origin из списка разрешены CORS (с credentials) и POST/PUT/
  DELETE/PATCH (CSRF origin-check).
- Запросы без заголовка `Origin` (curl, мобильные приложения) — разрешены.
- Same-origin запросы (Origin совпадает с Host) — разрешены.
- Чужой origin получает **самоописывающийся** 403:

```json
{ "message": "CSRF origin mismatch",
  "receivedOrigin": "http://10.0.0.5:8080",
  "allowedOrigins": ["http://localhost:8080", "http://192.168.1.20:8080"] }
```

Текущий allowlist всегда доступен опросом сервера:

```bash
curl http://localhost:8080/api/health | grep -o '"origins":\[[^]]*\]'
```

`deploy.sh` при каждом запуске идемпотентно добавляет недостающие
локальные origins (localhost/127.0.0.1/LAN-IP) и перечитает их с сервера в
итоговом выводе. Внешний домен:

```bash
./deploy.sh --set-origin https://chat.example.com   # добавит и перезапустит backend
```

---

## 3. Регистрация по инвайтам

По умолчанию `REGISTRATION_MODE=invite`: `/api/auth/register` требует
`inviteCode`, сравнение timing-safe (sha256 + timingSafeEqual — время ответа
не раскрывает совпадения префиксов). Режим и код читаются **на каждый
запрос** — смена значения в `.env` + перезапуск backend мгновенно меняет
поведение без пересборки.

```bash
./deploy.sh --invites        # текущий режим + код
./deploy.sh --rotate-invite  # новый код, перезапуск только backend
```

Ручное управление (`.env`):

```env
REGISTRATION_MODE=invite          # или open
REGISTRATION_INVITE_CODE=MY-CODE-123
```

после правки: `docker compose up -d backend`.

Фронтенд получает режим через публичный `GET /api/auth/registration-status`
и показывает поле «Инвайт-код» только в invite-режиме; ошибка 403
`INVITE_REQUIRED` отображается человекочитаемым сообщением.

Fail-closed: invite-режим без заданного кода отклоняет ВСЕ регистрации.

---

## 4. Sub-path (приложение в подкаталоге)

Пример: `https://example.com/zerochat/`.

1. `.env`: `FRONTEND_BASE_PATH=/zerochat/`
2. Сборка из исходников — build-arg прокидывается автоматически:
   `docker compose build frontend` (compose передаёт `VITE_BASE_PATH`).
3. Nginx-часть подхватит префикс на старте контейнера (entrypoint
   подставляет `${BASE_PATH}` в location'ы и SPA-fallback).

Важно: asset-URLы **запекаются при сборке** — если фронтенд уже собран без
префикса (deploy-архив), пересоберите его с `VITE_BASE_PATH=/zerochat/`.
API и WS адресуются от корня same-origin и расширяются по BASE_PATH в
рантайме (`src/lib/config/urls.ts`).

---

## 5. HTTPS

Терминируйте TLS на внешнем прокси (хостовой nginx/caddy/Traefik) перед
frontend-контейнером. Тогда:

- добавьте https-origin в allowlist: `./deploy.sh --set-origin https://chat.example.com`;
- `TRUST_PROXY=1` уже задан в compose — rate-limit по реальным IP;
- WebSocket поднимется до `wss://` автоматически (протокол страницы).

SameSite=None cookie включаются автоматически при `NODE_ENV=production`
(требуется HTTPS).

---

## 6. Ручной деплой без docker

Backend:

```bash
cd backend
npm ci --omit=dev
npx prisma generate
npx prisma migrate deploy      # DATABASE_URL из .env (см. .env.example)
node dist/server.js            # 5 секретов обязательны (fail-fast)
```

Frontend:

```bash
cd frontend
npm ci --legacy-peer-deps
npm run build                  # при sub-path: VITE_BASE_PATH=/zerochat/ npm run build
```

Отдавайте `frontend/dist/` любым статик-сервером и проксируйте `/api` и
`/ws` на backend:3001 (готовый шаблон — `frontend/nginx.conf.template`).

---

## 7. Диагностика

| Симптом | Причина/лечение |
|---------|-----------------|
| `CSRF origin mismatch` (403) | Origin нет в `FRONTEND_URL` — тело ответа содержит `allowedOrigins`; добавьте: `./deploy.sh --set-origin <origin>` |
| Порт занят | `ss -ltn \| grep <port>`, смените `FRONTEND_PORT` |
| `ERR_MODULE_NOT_FOUND: prom-client` | устаревший образ: prom-client/pino/ws теперь в `dependencies` — пересоберите |
| `ENCRYPTION_KEY must be set` | не заданы секреты прода — см. `.env.docker.example` |
| Регистрация «403 инвайт-код» | `./deploy.sh --invites` покажет текущий код; `--rotate-invite` сгенерирует новый |
| `crypto.randomUUID is not a function` | устаревший бандл: в текущем коде uuid()-хелпер с fallback — пересоберите фронтенд |

Логи: `docker compose logs -f backend` (или `./deploy.sh --logs`).
Health: `GET /api/health` и `GET /api/health/detailed`.

---

## 8. Релиз-архивы и восстановление (протокол v3, директива трёх архивов)

Релиз собирает `scripts/make-release.sh`. На выходе РОВНО три архива
(директива владельца 2026-09-19: «три последние версии приложения, гитхаб
и релиз (деплой)»):

- `versions-<version>.tar.gz` — три последние версии приложения, каждая
  полным §11-набором (github+deploy zips, SBOM, SHA256SUMS);
- `github-<version>.zip` — исходники текущего релиза для GitHub (§11.3);
- `deploy-<version>.zip` — текущий релиз для развёртывания (§11.2);
- рядом `SHA256SUMS.txt` (RULES §11.4).

Локации: витрины `download/` и `upload/` (плоско, верхний уровень, ровно
три архива + суммы) и хранилище `~/zerochat-release/<version>/`
(retention: 3 последние версии). Протокол v2 (git-bundle'ы каждой итерации
в `zerochat-archives/`, ADR-0002) отменён той же директивой: накопление
бандлов (до 2 ГБ) признано избыточным — история коммитов целиком живёт
в `.git`, теги `v*` воспроизводимы, последние три версии — в
`versions-<v>.tar.gz`.

Восстановление после отката среды (если `~/` выжил):

```bash
# 1) источник текущей версии — github-архив из ~/zerochat-release/
unzip -q ~/zerochat-release/<version>/github-<version>.zip -d restored/
# 2) полная история — из выжившего .git (или заново с тега v<version>)
```
