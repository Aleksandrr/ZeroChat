# Кэш знаний по библиотекам

Протокол ведения — RULES.md §5.2: «искать → класть → перечитывать →
обновлять». Новые записи: `/docs/lib/<имя-библиотеки>/` c `README.md`,
`api.md`, `gotchas.md`; существующие файлы эпохи ревью лежат плоско —
при первом существенном обновлении темы переносятся в формат §5.2.

> **Легаси-статусы.** Таблица ниже зафиксировала состояние на момент
> ревью (2026-08-25). Использовать как историю находок, НЕ как текущее
> состояние: найденные проблемы закрыты в задачах ревью (git-история).

| Документ | Компонент | Итог ревью (2026-08-25) |
|---|---|---|
| [signal-wasm-0.6-migration.md](./signal-wasm-0.6-migration.md) | `@getmaapp/signal-wasm` 0.2.x → 0.6.x | breaking changes 0.4/0.6 — миграция описана |
| [fastify-error-handling.md](./fastify-error-handling.md) | Fastify `setErrorHandler` | баг 500 + утечка сообщений — закрыт |
| [rate-limit-trust-proxy.md](./rate-limit-trust-proxy.md) | `@fastify/rate-limit` + `trustProxy` | поведение за прокси — закрыто (TRUST_PROXY) |
| [eslint-toolchain-compat.md](./eslint-toolchain-compat.md) | ESLint 10 / TS 7 / typescript-eslint / jsx-a11y | совместимость версий, override peer-deps |
| [webcrypto-keystore-audit.md](./webcrypto-keystore-audit.md) | AES-GCM keystore (IndexedDB) | корректно; компромиссы задокументированы |
| [ws-auth-and-x3dh-trust.md](./ws-auth-and-x3dh-trust.md) | JWT в WS-URL, верификация X3DH-подписей | рекомендации приняты |
| [identity-pop-gv2-qr.md](./identity-pop-gv2-qr.md) | Identity PoP (`zc-pop-v1`-челлендж), GV2-приватные группы, QR safety numbers | контракты фич 1.3.0 build 27 |

## Сводка ключевых выводов ревью

1. **signal-wasm 0.6.6**: `decryptMessage` возвращает
   `WasmDecryptResult` (нужен `.plaintext`); `distributionId` обязан
   быть UUID-строкой (чат-идентификаторы — cuid).
2. **Fastify**: `setErrorHandler` обязан учитывать `error.statusCode`,
   иначе ошибки валидации превращаются в 500.
3. **rate-limit за прокси**: без `trustProxy` весь трафик делит один
   бакет лимитов по IP прокси.
4. **Линт**: `typescript-eslint@8` не поддерживает TS 7 (tsgo) —
   фронтенд даунгрейднут на TS 5.8; `eslint-plugin-jsx-a11y@6.10.2`
   несовместим с eslint 10 по peer-deps — override.
5. **Keystore (WebCrypto/IndexedDB)**: корректен; fail-open fallback в
   `unwrapSecret` — осознанный компромисс миграции.
