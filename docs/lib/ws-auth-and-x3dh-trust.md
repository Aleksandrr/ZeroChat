# WS-аутентификация по токену в URL и верификация X3DH-подписей

## Часть 0. Контур валидации после удаления клиентского HMAC (iter #68)

Вопрос владельца: «Ты вырезал хаймарс-подпись — как теперь валидировать
пакеты и клиента?»

Кратко: клиентский HMAC **не валидировал** ничего — его мастер-секрет
(`VITE_HMAC_SECRET`) зашивался в JS-бандл и извлекался из DevTools, т.е.
подпись можно было подделать за минуты; она давала ложное чувство защиты.
Валидацию и до, и после удаления делают другие механизмы — ниже полный
контур по слоям.

### Клиент (кто стучится)

| Слой | Механизм | Где |
|---|---|---|
| REST | `Authorization: Bearer <JWT>` (HS256, алгоритм запинен, TTL 15m), preHandler на каждом защищённом роуте | `middleware/auth.ts`, `utils/jwt.ts` |
| Refresh | httpOnly-cookie `SameSite=Lax` + ротация с привязкой к хешу (tokenHash) + детекция переиспользования (ревок семьи) | `utils/jwt.ts`, `routes/auth.ts` |
| CSRF | origin-allowlist (FRONTEND_URL, mульти-origin) | интеграционные тесты `csrf-origin.test.ts` |
| WS | JWT (query `?token=` или заголовок upgrade-запроса) → устройство существует и активно → `signalDeviceId` привязан (иначе close 4003) → `verifiedAt` пройден (иначе close 4004) | `ws/auth/index.ts`, `ws/handler/index.ts` |
| Устройство | верификация нового устройства 6-значным кодом, доставленным на уже-верифицированное устройство | `routes/devices-verification.ts` |
| Rate-limit | глобальный/per-user cap соединений (C7), auth-лимиты, file-лимиты (Redis) | `ws/index.ts`, `middleware/rate-limit.ts` |

Каждая WS-команда дополнительно проходит: Zod-схему (`command-schemas.ts`)
→ проверку прав (`handler/permissions.ts`) → сверку отправителя с payload
(SENDER_MISMATCH / ISSUER_MISMATCH).

### Пакеты (сообщения)

1. **Транспортный уровень (сервер)** — форма, а не содержание: Zod-схема
   команды, размер (≤100 MB, толеранс declared/actual 10%), rate-limits,
   членство в чате и роль. Сервер — релей, он намеренно не умеет читать
   содержимое (E2EE).
2. **Криптографический уровень (клиент)** — вот где настоящая валидация
   пакета: PQXDH/X3DH-хендшейк привязывает сессию к identity-ключам обеих
   сторон и верифицирует Ed25519-подпись signed pre-key (Rust-side
   libsignal; JS-фасад покрыт регрессионным тестом «tampered SPK
   rejected»); Double Ratchet даёт AEAD-MAC на каждое сообщение —
   подделка/реврайт = провал дешифрования у получателя. Поддельное
   «сообщение от Алисы» сервер может переслать, но Боб его не расшифрует.
3. **Идентичность собеседника (клиент)** — TOFU-машина safety numbers
   (`lib/signal/safety-number.ts`): первое предъявление identity-ключа
   запоминается; смена ключа = статус `changed` и предупреждение;
   подтверждение — только вручную по сверке 60-значного числа вне канала.
   С #68 событие фиксируется и в живом флоу (установка сессии и приём
   PreKeyMessage), а не только в панели настроек.

### Что изменилось в #68 (чистка хвостов)

`HMAC_SECRET` оставался «обязательным в проде» (secrets-check,
docker-compose, deploy.sh, .env-шаблоны), хотя его никто не читал —
деплой мог упасть из-за неиспользуемого секрета. Удалён из всех
шаблонов и fail-fast списка; регрессия зафиксирована тестами
(`secrets-check.test.ts`, прод-бут в `csrf-origin.test.ts`).

## Часть 1. JWT в query-string WebSocket

Источники:
- OWASP WebSocket Security Cheat Sheet:
  https://cheatsheetseries.owasp.org/cheatsheets/WebSocket_Security_Cheat_Sheet.html
- https://security.stackexchange.com/questions/276235
- https://stackoverflow.com/questions/49793660

Ситуация в ZeroChat: `backend/src/ws/handler/index.ts:86` берёт токен из
`url.searchParams.get('token')` (фолбэк — заголовок Authorization upgrade-
запроса).

Консенсус источников:
- Спецификация WebSocket API **не позволяет** передавать кастомные заголовки
  при handshake — поэтому токен в query или cookie — общепринятая практика
  (websocket.org: «Authenticate with JWT tokens passed as a query parameter
  or cookie during the upgrade request»).
- Главный риск — **утечка URL в логи** прокси/сервера и Referer-подобные
  поверхности. JWT живёт 15 минут, что снижает риск, но не устраняет.

Практические рекомендации (OWASP):
1. Предпочитать **cookie** (httpOnly, SameSite=Strict) для handshake, если
   архитектура позволяет — в ZeroChat refresh уже в cookie.
2. Если query-токен — короткий TTL (есть: 15m) + ротация.
3. Отдельный одноразовый short-lived ticket для WS-handshake вместо reuse
   access-токена.

Что меняем сейчас (минимально): **ничего критичного** — уровень риска
средний; отмечено в backlog. Опция `Sec-WebSocket-Protocol` как канал
передачи токена — тоже валидный путь (браузер отправляет его в handshake).

## Часть 2. Верификация подписи signed pre-key (X3DH)

Источники:
- Спецификация X3DH (Signal):
  https://signal.org/docs/specifications/x3dh
- https://crypto.stackexchange.com/questions/83284

Ключевая цитата спецификации X3DH:

> Alice verifies the prekey signature and aborts the protocol if
> verification fails.

Т.е. **инициатор сессии обязан проверить Ed25519-подпись signed pre-key
identity-ключом собеседника до начала DH** — это единственная защита от
подмены SPK сервером/MITM на этапе установления сессии.

Ситуация в ZeroChat:
- `frontend/src/lib/signal/core/x3dh.ts:252` — функция
  `verifySignedPreKeySignature()` реализована корректно (реальный Ed25519,
  strip 0x05-префикса, fail-closed, длина подписи 64) и покрыта тестами.
- НО: в продакшн-потоке установления сессии
  (`lib/signal/index.ts → processPreKeyBundle → W.processPreKeyBundle`) она
  **не вызывается** — проверка целиком делегирована signal-wasm
  (`processPreKeyBundle` Rust-side выполняет verification (libsignal
  `protocol::process_prekey_bundle` отклоняет неверную подпись ошибкой
  `UntrustedIdentity`/`InvalidSignature` — это поведение libsignal, оно
  соответствует спецификации).

Проверено по исходникам signal-wasm (`src/lib.rs`, GitHub main): в
`process_pre_key_bundle` вызывается `protocol::process_prekey_bundle` из
libsignal, который верифицирует подпись SPK (или не верифицирует при
`identity_key` в trust-on-first-use режиме — зависит от key-предзагрузки
identity store).

### Рекомендация

Не дублировать проверку в JS (двойная верификация бессмысленна), но
**добавить явный тест**, фиксирующий, что подделанная подпись SPK
отвергается фасадом `processPreKeyBundle` — это регрессионная защита от
будущих изменений signal-wasm. Тест добавлен в `signal-wasm.test.ts`
(«rejects a tampered signed pre-key signature»).

Дополнительно: trust-on-first-use для identity key — сервер может отдать
первый раз ключ атакующего. Safety numbers (уже реализованы:
`generateSafetyNumber`) — правильный инструмент ручной верификации; UI
должен поощрять сверку. `verifyScannableFingerprint` (signal-wasm 0.5+) —
кросс-перспективная проверка QR — стоит мигрировать с deprecated
`verifySafetyNumber`.
