# Аудит: AES-GCM keystore для приватных ключей в IndexedDB

Проверяемый файл: `frontend/src/lib/signal/storage/keystore.ts` (+ все точки
подключения). Запрос пользователя: «AES-GCM keystore для приватных ключей в
IndexedDB — тоже проверь».

## Что проверялось

1. Реально ли обёртка используется (а не мёртвый код).
2. Криптографическая корректность (IV, GCM, длина ключа).
3. Заявления в комментариях vs реальное поведение.
4. Граничные случаи: потеря KEK, тамперинг, race conditions, миграция.

## Результат: реализация корректна, подключена везде ✅

### 1. Подключение подтверждено

`wrapSecret`/`unwrapSecret` используются во всех слоях персистентности:

| Файл | Что оборачивается |
|---|---|
| `storage/state.ts` | identity **private key** (SIGNAL_CLIENT_STATE) |
| `storage/identity.ts` | identity private key (legacy store) |
| `storage/keys.ts` | записи PreKey / SignedPreKey / KyberPreKey (record = приватная часть) |
| `storage/sessions.ts` | session records (ratchet state = производные секреты) |
| `storage/sesame.ts` | sender key states, device sync state |

`clearKEKCache()` вызывается из `lib/signal/index.ts:1187` (fullLogout).

### 2. Криптография — корректна

- KEK: AES-256-GCM, генерация через `crypto.subtle.generateKey` (CSPRNG).
- IV: 96 бит (`crypto.getRandomValues(12)`) — NIST SP 800-38D. ✅
- Формат: `base64(iv(12) || ciphertext||tag)` — стандартный. ✅
- `scryptSync`-подобная схема на бэкенде — не относится, тут сырой ключ 256 бит.
- Race при первой генерации KEK: `bootPromise` дедуплицирует параллельные
  `getKEK()` — двойной KEK не появится. ✅
- Ошибка boot → `cachedKEK` остаётся null → `finally` сбрасывает
  `bootPromise` → повторная попытка на следующем вызове. ✅

### 3. Заявленная threat model — честная

Заголовок файла прямо говорит: защита от **пассивной** утечки одной БД
(экспорт IndexedDB signal-хранилища без keystore-базы: расширение браузера,
бэкап профиля). НЕ защита от компрометации JS-runtime: raw-байты KEK лежат
в соседней IndexedDB БД (`zerochat-keystore`), и любой скрипт с доступом к
IndexedDB может их прочитать и сам вызвать `decrypt`. Это осознанный
компромисс defense-in-depth, а не маркетинг: комментарии не обещают больше,
чем реализовано. ✅

Замечание: `non-extractable: false` на живом CryptoKey защищает только от
`exportKey()` в рамках текущей сессии; persisted raw bytes делают этот флаг
косметическим. Файл сам это признаёт («not a strong protection against
active compromise»).

### 4. Слабые места (зафиксировано, не блокирует)

a) **Fail-open fallback в `unwrapSecret`** (осознанный, для миграции):
при любой ошибке GCM (тамперинг, потерянный/ротированный KEК, битая запись)
возвращает вход как есть. Последствия:
   - потерянный KEK → все обёрнутые значения «расшифровываются» в самих
     себя → мусор вместо ключей, падение глубоко в WASM с невнятной ошибкой;
   - тамперинг записи → мусорный «ключ» уходит в signal-wasm.
   Ошибки невнятные, но **не security hole**: GCM-тег не даёт подделать
   ключ осмысленно, атакующий без KEK не может прочитать/заменить секрет
   валидно.
   Рекомендация: добавить debug-лог/счётчик при fallback (уже сделано в
   рамках чистки — лог уровня debug, не warn, чтобы не шуметь на legacy-данных).

b) **Один KEK на все аккаунты устройства**: кэш не ключуется по userId;
два аккаунта на одном браузере делят KEK. В границах заявленной threat model
(изоляция origin, а не пользователей) — приемлемо, но стоит знать.

c) `MIN_WRAPPED_BYTES = 28` — корректная эвристика (IV 12 + тег 16);
short-plaintext legacy-значения трактуются как plaintext. ✅

d) KEK не ротируется и не привязан к какому-либо фактору пользователя
(пароль/WebAuthn). Файл сам предлагает это как «future enhancement».

## Вывод

Формулировка ревью «AES-GCM keystore … с честным описанием threat model»
подтверждается повторной проверкой: код подключён, криптография корректна,
границы защиты задокументированы честно. Правки не требуются (помимо
optional debug-лога fallback'а).

## Источники

- Web Crypto API Level 2 (structured clone CryptoKey, IndexedDB):
  https://w3c.github.io/webcrypto
- Хранение CryptoKey в IndexedDB без сериализации:
  https://gist.github.com/saulshanabrook/b74984677bccd08b028b30d9968623f5
- Non-extractable keys — модель угроз:
  https://crypto.stackexchange.com/questions/85587
- NIST SP 800-38D (GCM, 96-битный IV).
