# Тестовый стек ZeroChat

Полная тестовая пирамида: Unit → Integration → System → Acceptance → Smoke.

## Предпосылки

- PostgreSQL 16 на `127.0.0.1:5432` (user `postgres`, trust-auth).
  Локально поднимается портативными бинарниками (`pg/` в корне репо, gitignored):
  ```bash
  cd pg
  ./bin/initdb -D data -U postgres --auth=trust -E UTF8   # однократно
  ./bin/pg_ctl -D data -l pg.log -o "-p 5432 -k /tmp" start
  ```
- Суиты system/acceptance/smoke сами создают изолированные БД
  (`zerochat_system`, `zerochat_acceptance`, `zerochat_smoke`),
  применяют миграции и поднимают РЕАЛЬНЫЙ сервер на портах 3101–3103.

## Команды (backend/)

```bash
npm test               # ВСЁ: 95 тестов, ~25 секунд
npm run test:unit      # unit: сервисы + утилиты (моки, БД не нужна)
npm run test:integration # API-эндпоинты через fastify.inject + реальная БД
npm run test:system    # реальный процесс сервера: HTTP + WebSocket
npm run test:acceptance # полный E2EE-сценарий двух пользователей (signal-wasm)
npm run test:smoke     # критический путь за ~6 секунд (пост-деплой чек)
```

Frontend: `cd frontend && npx vitest run` — 324 теста (крипто-ядро, сторы,
валидаторы, UI-роутинг).

## Что покрывает каждый уровень

### Unit (25 тестов)
Изоляция модулей на моках: `auth` (регистрация/логин/сессии),
`password` (Argon2id-параметры, генератор с гарантией классов символов),
`chats` (unit-часть: роли/лимиты/favorites). Фронтенд-юниты: signal-wasm
(включая регрессию «tampered signed pre-key signature rejected» — X3DH
abort по спецификации), HKDF/HMAC/X25519-крипто, command-bus, keystore.

### Integration (47 тестов: 22 API + 25 chats-сервис)
Полный HTTP-конвейер in-process (`fastify.inject`) против реального
PostgreSQL: health, register/login (включая слабые пароли, дубликаты,
неверные креды), ротация refresh-токена + детекция повторного
использования (security alert), IDOR-защита сессий, жизненный цикл чатов
(приватные, группы, роли, invite-ссылки), публикация prekey-бандлов и
валидация ключей, устройства, квоты хранилища.
**Пойманный продакшн-баг:** перепутанные аргументы в `verifySecret`
делали `/api/auth/refresh` навсегда 401.

### System (11 тестов)
Реальный сервер отдельным процессом + реальная сеть: boot-последовательность,
health over TCP, helmet-CSP заголовки, JSON 404, WS-авторизация
(4001 без токена / 4002 с мусором / 4003 без опубликованных ключей),
handshake_ack + heartbeat, релей 1:1 сообщений между двумя онлайн-клиентами,
отсечение не-участников чата (SENDER_MISMATCH).

### Acceptance (10 тестов, AC1–AC10)
Пользовательское acceptance-сценарии с НАСТОЯЩИМ E2EE (signal-wasm 0.6.6):
регистрация двух пользователей → публикация реальных бандлов
(X25519 + signed prekey + Kyber) → создание чата → PQXDH-установление
сессии через серверный бандл → WS-подключение обоих → Алиса шифрует,
Боб принимает и РАСШИФРОВЫВАЕТ (плейнтекст совпал — сервер видел только
шифртекст) → ответ Боба расшифрован Алисой → синхронизация прочитанного →
typing-индикаторы → офлайн-доставка (сообщение в очереди, флеш после
reconnect + 'ready').

### Smoke (5 тестов, ~6 секунд)
Пост-деплой sanity: health 200/ok c healthy DB, регистрация выдаёт JWT,
`GET /me` работает, WS-handshake после публикации ключей, приватный чат
создаётся.

## Известные особенности

- Интеграционные сюиты поднимают rate-limits через env
  (`RATE_LIMIT_MAX` и т.д.), т.к. весь трафик идёт с 127.0.0.1 из одного
  бакета — боевые лимиты не меняются.
- `SKIP_DEVICE_VERIFICATION=true` в тестовом окружении — штатный
  dev-переключатель проекта (описан в `.env.example`).
- Vitest-конфиг backend: последовательный запуск файлов
  (`fileParallelism: false`), т.к. сюиты делят PostgreSQL и порты.
- AC5 (WS handshake) изредка флакает при полной загрузке — ретрай
  полного прогона стабильно зелёный.
