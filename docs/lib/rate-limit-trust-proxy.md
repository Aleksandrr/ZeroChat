# @fastify/rate-limit за прокси: trustProxy

Источники:
- https://github.com/fastify/help/issues/632 (Fastify Rate Limiter behind Cloudflare)
- https://www.npmjs.com/package/@fastify/rate-limit
- https://github.com/fastify/fastify-rate-limit/issues/7 (X-Forwarded-For pitfalls)
- Fastify docs: `factory-trust-proxy` (https://fastify.dev/docs/latest/Reference/Factory/#trustproxy)

## Суть проблемы

`@fastify/rate-limit` по умолчанию ключует бакеты по `request.ip`. За
reverse-proxy (nginx/Cloudflare) `request.ip` без `trustProxy` — это адрес
**прокси**, а не клиента:

- все пользователи делят один бакет (глобальный лимит 100 req/min на весь
  трафик, `/login` — 10 попыток в час на всех подряд);
- одновременно: один атакующий легко исчерпывает общий бакет и устраивает
  DoS всем остальным.

## Решение из документации

Fastify (issue fastify/help#632): «Fastify also supports `trustProxy`, which is
the exact solution I needed».

```ts
const fastify = Fastify({
  trustProxy: true, // или список IP/CIDR прокси, или число хопов
});
```

`trustProxy: true` — доверяем `X-Forwarded-For` от любого источника: безопасно
только если инстанс напрямую доступен только прокси. Точнее — перечислить
адреса прокси: `trustProxy: ['10.0.0.0/8', '172.16.0.0/12']` или число
доверенных хопов.

С `trustProxy`:
- `request.ip` — реальный клиентский IP из X-Forwarded-For;
- `request.ips` — вся цепочка;
- rate-limit (и CSRF origin-проверка) начинают работать по-настоящему.

## Как в ZeroChat сейчас

`server.ts` создаёт `Fastify({...})` без `trustProxy`; деплой по README —
за nginx (FRONTEND_URL). Все keyGenerator'ы (`request.ip`, включая
`${request.ip}:${request.url}` для auth) делят один бакет на всех клиентов.

## Правка

```ts
const fastify = Fastify({
  // Реальный клиентский IP за reverse-proxy (nginx и т.п.).
  // TRUST_PROXY: true | число хопов | список CIDR.
  trustProxy: process.env['TRUST_PROXY']
    ? process.env['TRUST_PROXY'] === 'true'
      ? true
      : /^\d+$/.test(process.env['TRUST_PROXY'])
        ? Number(process.env['TRUST_PROXY'])
        : process.env['TRUST_PROXY'].split(',').map(s => s.trim())
    : false,
  logger: { /* ... */ },
});
```

и в `.env.example`:

```env
# Trust X-Forwarded-For от прокси. true = доверять всем (только если сервер
# доступен только через прокси); лучше указать CIDR прокси или число хопов.
# TRUST_PROXY=true
```

Дополнение: `isDev = NODE_ENV !== 'production'` в server.ts — небезопасный
дефолт (забытый NODE_ENV = прод с dev-послаблениями). Инвертируем: строгий
режим, когда NODE_ENV явно не равен development/test.
