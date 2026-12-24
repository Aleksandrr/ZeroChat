# Fastify: корректный setErrorHandler

Источники:
- https://fastify.dev/docs/latest/Reference/Errors
- https://stackoverflow.com/questions/69967582/how-to-work-with-error-handling-in-fastify
- https://github.com/fastify/fastify/issues/4048

## Что говорит документация Fastify

1. `setErrorHandler(error, request, reply)` получает ошибку, брошенную в
   синхронном коде роута/хуков или переданную в `done(err)`.
2. **Встроенные ошибки Fastify (`FastifyError`, в т.ч. ошибки парсинга тела,
   схемы, rate-limit) несут свой статус в `error.statusCode`** — кастомный
   хендлер обязан его уважать, иначе клиент получает неверный код ответа.
3. Если хендлер не установлен, Fastify сам использует `error.statusCode`
   (дефолт 500) и в проде скрывает `error.message` для 5xx.
4. Ошибки, брошенные в асинхронных хуках до ответа, попадают в error handler;
   `reply.sent`-состояние нужно проверять (`reply.sent === false`).

Рекомендуемый каркас:

```ts
fastify.setErrorHandler((error, request, reply) => {
  const statusCode =
    (error as FastifyError).statusCode ??
    (error as any).status ??
    (error as any).statusCode ??
    500;

  request.log.error({ err: error, statusCode }, 'request failed');

  // 5xx: не раскрываем internals; 4xx: сообщение безопасно для клиента
  const message =
    statusCode >= 500 ? 'Internal Server Error' : error.message;

  if (!reply.sent) {
    reply.code(statusCode).send({ error: 'Error', message, statusCode });
  }
});
```

## Как в ZeroChat сейчас (баг)

`backend/src/server.ts:244`:

```ts
fastify.setErrorHandler((error, _request, reply) => {
  fastify.log.error(error);
  const errorMessage = error instanceof Error ? error.message : 'Unknown error';
  reply.code(500).send({ error: 'Internal Server Error', message: errorMessage });
});
```

Последствия:
- `ChatError` (сервисный класс с `statusCode` 400/403/404), `ZodError`,
  ошибки `@fastify/rate-limit` (429), ошибки парсинга JSON — всё становится 500.
- Клиенту отдаются сырые `error.message`, включая детали Prisma
  (имена таблиц/полей) — information disclosure.

Смежное: роуты `auth.ts` оборачивают handler в try/catch и возвращают
`error.message` — для ожидаемых пользовательских ошибок это допустимо,
но для неожиданных исключений тоже утекает internals. Сначала чинится
глобальный хендлер, затем выборочно — роуты.

## Правка (server.ts)

```ts
import { FastifyError } from 'fastify';

fastify.setErrorHandler((error: unknown, request, reply) => {
  const statusCode =
    (error as FastifyError).statusCode ??
    (error as { status?: number }).status ??
    500;

  request.log.error({ err: error, statusCode }, 'request failed');

  const message =
    statusCode >= 500 ? 'Internal Server Error'
    : error instanceof Error ? error.message : 'Request failed';

  if (!reply.sent) {
    reply.code(statusCode).send({ error: 'Error', message });
  }
});
```

Гарантии: статус берётся из ошибки; 5xx-сообщения скрыты; лог остаётся
полным (pino сериализует `err` со стеком).
