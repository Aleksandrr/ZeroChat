# Окружение разработки

## Требования

- Node.js 24, npm; PostgreSQL 16 (тестам бэкенда).
- Redis — опционально (без него rate-limit в памяти процесса).

## Установка

```bash
cd backend  && npm ci && cp .env.example .env && npx prisma migrate dev
cd frontend && npm ci --legacy-peer-deps
```

Секреты в `.env` — только локальные значения (§7.4); шаблоны:
`backend/.env.example` (ручной деплой), `.env.docker.example` (docker).

## Запуск

```bash
npm run dev   # backend :3001, frontend :5173 (:3000)
```

## Проверки (ворота §2.2)

```bash
npm run lint && npx tsc --noEmit && npm test && npm run build   # в каждой директории
```

Тестам бэкенда нужен PostgreSQL с БД `zerochat_test`:

```bash
createdb zerochat_test 2>/dev/null || true
DATABASE_URL="postgresql://postgres@127.0.0.1:5432/zerochat_test" npx prisma migrate deploy
DATABASE_URL="postgresql://postgres@127.0.0.1:5432/zerochat_test" npm test
```

Порядок и детали тестирования — [testing.md](testing.md).

## Известные ловушки среды (этот воркспейс)

- `prisma generate` не запускается автоматически после `npm ci` —
  выполнить вручную, иначе `.prisma/client/default` не найден.
- Фоновые процессы (PG) не переживают завершение bash-вызова песочницы —
  перед каждым DB-шагом: `bash scripts/pg-up.sh` (из корня репозитория).
