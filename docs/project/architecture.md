# Архитектура ZeroChat

## Компоненты

```text
                       ┌────────────────────────────────────────┐
 Браузер (React SPA)   │  nginx: статика frontend/dist          │
 ┌──────────────────┐  │         /api → backend:3001 (REST)     │
 │ TanStack Router  │  │         /ws  → backend:3001 (WS)       │
 │ TanStack Query   │  └────────────────────────────────────────┘
 │ Zustand stores   │            │
 │ Radix + Tailwind │            ▼
 │                  │   ┌──────────────────────┐    ┌──────────┐
 │ SharedWorker WS  ├──►│ Fastify 5 (backend)  ├───►│ Postgres │
 │ signal-wasm E2EE │   │ REST /api + WS /ws   │    │ (Prisma)│
 │ IndexedDB        │   │ JWT, argon2id,       │    └──────────┘
 │ keystore         │   │ rate-limit, helmet   │    ┌──────────┐
 └──────────────────┘   │ health /metrics      ├───►│ Redis    │
                        └──────────────────────┘    │(опционально)│
                                                   └──────────┘
```

## Backend (`backend/src/`)

- `server.ts` — сборка Fastify: CORS-allowlist из `FRONTEND_URL`,
  CSRF origin-гейт с диагностическим 403, helmet, rate-limit.
- `routes/` — REST: `auth` (регистрация с invite-гейтом, логин, refresh,
  сессии), `users`, `chats`, `keys` (Signal PQXDH), `devices`, `sync`,
  `storage` (квота), `health` (включая `cors.origins` для диагностики).
- `ws/` — WebSocket-шлюз: JWT при handshake, менеджер соединений,
  обработчики чатов; буферизация и реконнекты на клиенте.
- `middleware/validation.ts` — схемы входов на границе (typeof-гарды).
- `services/` — бизнес-логика (auth, chats, devices, sync, квоты).
- `prisma/` — схема и миграции; JSON-колонки через `utils/prisma-json`.

## Frontend (`frontend/src/`)

- `routes/`, `routeTree.gen.ts` — TanStack Router (file-based).
- `lib/signal/` — E2EE: X3DH, Double Ratchet, keystore (IndexedDB,
  AES-GCM через WebCrypto — см. [lib/webcrypto-keystore-audit.md](../lib/webcrypto-keystore-audit.md)).
- `lib/websocket/` — клиент WS в SharedWorker.
- `lib/webrtc/` — звонки (P2P mesh, сигналинг через WS).
- `lib/media/` — вложения (сжатие/шифрование до отправки).
- `stores/`, `queries/`, `contexts/`, `components/` — состояние и UI.

## Ключевые потоки

- **Регистрация**: фронт опрашивает `GET /api/auth/registration-status`;
  в режиме `invite` поле кода обязательно; код сверяется timing-safe.
- **Сообщение**: шифруется на устройстве отправителя (Double Ratchet) →
  WS-кадр → сервер хранит шифртекст → получатели расшифровывают локально.
- **Деплой**: `deploy.sh` генерирует секреты и инвайт-код, определяет
  origins (localhost/LAN-IP), собирает стек, проверяет health и печатает
  итог — URL доступа и инвайт-код.

## Развёртывание

`docker-compose.yml` (source-сборка) и runtime-варианты Dockerfile.*
из deploy-архива (готовые dist). Подробности — [runbook.md](runbook.md).
