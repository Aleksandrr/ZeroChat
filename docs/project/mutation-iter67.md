# Мутационное тестирование — итерация #67 (mutator deep-check)

Дата:        2026-10-30
Директива:   «Погнали мутационную итерацию» (открытый вопрос из планов
             005/006/007: «мутационное тестирование — отдельной итерацией
             по директиве владельца»)
Инструмент:  Stryker 10.1.1 + @stryker-mutator/vitest-runner 10.1.1
             (devDep обеих проектов, §4.1 — последняя стабильная)
Инфра:       `bash scripts/ub/mutation-run.sh` — прогон + отчёты + рэтчет;
             базлайн `scripts/ub/baselines/mutation.json` (covered score
             по файлу, только вверх); конфиги `*/stryker.mutation.conf.json`
             + `*/vitest.mutation.config.ts` (быстрый безопасный скоуп
             тестов: чистые unit + vi.mock — без реальных БД и спавна
             серверов, чтобы параллельные воркеры Stryker не ломали друг
             другу фиксированные порты/БД).

## Итоги «kill the survivors»

| Цель | Мутантов | Было (total / covered) | Стало (total / covered) |
|---|---|---|---|
| backend, 10 модулей | 989 | 50.4% / 69.2% | **70.6% / 89.6%** |
| frontend, lib/signal крипто-ядро (10 модулей) | 1114 | 42.2% / 75.1% | **51.4% / 77.3%** |

Пер-файлово (covered score после итерации):

- backend: keys-helpers 100 · crypto-utils 100 · backup-codes 95.0 ·
  crypto-at-rest 94.5 · jwt 93.1 · login-guard 92.6 · password 92.0 ·
  avatar-at-rest 90.5 · sanitize 88.9 · avatar-validation 78.5
- frontend: kyber 90.4 · double-ratchet 90.1 · safety-number 89.6 ·
  utils/crypto 86.7 · keystore 75.0 · pqxdh 77.8 (покрыт лишь 9 мутантов) ·
  x3dh 71.6 · signal-crypto 20.8 · signal-skdm 0 · bundle-converter 0

Прогоны: бэ ~3 мин, фе ~9 мин (2 CPU, perTest-coverage, concurrency 2).
Полные отчёты: `scripts/ub/reports/mutation/{backend,frontend}.json`
(перегенерируются `mutation-run.sh`, не коммитятся).

## Найденное и закрытое в коде (не тестами)

1. **Мёртвый крипто-модуль `services/crypto-utils.ts`**: из 10 экспортов
   живы были 2 (`decodePublicKey`→`decodeBase64`, `isValidPublicKey`);
   HMAC-семейство (createHmac/verifyHmac) осталось от удалённого
   HMAC-флоу (см. keys-helpers.ts: секрет валился в бандл фронта).
   Модуль ужат до `decodeBase64`; 8 мёртвых функций удалены вместо
   написания тестов на мёртвый код («Subtract Before You Add»).
2. **Декоративная валидация signedPreKey**: `keys-pqxdh-publish.ts`
   проверял `signedPreKey.pub` через `isValidPublicKey`, который принимает
   ЛЮБОЙ непустой base64. Заменено на строгий `isPublicKey` (33 байта +
   0x05 DJB-префикс) — той же формой, что identity/one-time ключи.
3. **`isPublicKey` не проверял 0x05-префикс** (докблок обещал): добавлена
   проверка префикса. Радиус: 5 call-site'ов в publish/fetch, все ключи
   из libsignal (всегда 0x05). Интеграционный файл ключей на реальной БД
   прошёл.
4. **Сброс лока при неудаче во время активной блокировки**
   (`utils/login-guard.ts`): форма `state.lockedUntil < now ? count+1 : 1`
   при неудаче в окне лока обнуляла счётчик И lockedUntil — гонка мимо
   checkLock разблокировала аккаунт. Fail-closed: активный лок
   сохраняется, окно не продлевается и не сбрасывается.
5. **Ротация refresh-токена без хеша** (`utils/jwt.ts`): токен без
   tokenHash (легаси до миграции 20260220133650) ротировался без
   второй проверки. Fail-closed: отказ («Invalid refresh token»).
   Продукт не запущен — легаси-строк в боевых БД нет.
6. Устаревшее сообщение об ошибке в publish («32 bytes for Ed25519» при
   проверке 33-байтной X25519-формы) исправлено на честное.

## Новые тесты (+118: бэ +92, фе +26)

- `be services/__tests__/crypto-utils.test.ts` — decodeBase64 (3)
- `be routes/__tests__/keys-helpers.test.ts` — валидаторы ключей +
  security-бюджеты rate-limit (10)
- `be utils/__tests__/jwt-rotation.test.ts` — ротация, leak detection
  (SECURITY_ALERT + revoke-all + лог), легаси-отказ, точная форма
  persistence, оба генератора, env-резолв секрета (17)
- `be utils/__tests__/crypto-at-rest.test.ts` — конверт, ошибки,
  идемпотентность, env-контракт, якоря regex соли, оракул внешней
  реализации dev-фоллбеков (22)
- `be utils/__tests__/password-timing.test.ts` — кеш dummy-хеша,
  параметры argon2id, глотание ошибок (3)
- расширения: password (границы 8/128, PHC-параметры, генератор),
  sanitize (maxLength 0, \v/\u2028, границы), login-guard (гонки, gc,
  staleness, fake-таймеры), backup-codes (точный SHA-256, коллизии,
  селекты, constant-time), avatar-validation (матрица magic bytes «каждый
  байт несущ», граница 12 байт), avatar-at-rest (лог деградации)
- `fe lib/__tests__/signal-safety-number.test.ts` — форматирование,
  constant-time сравнение, полная TOFU-машина (26)

## Эквивалентные мутанты (задокументировано, не убивается)

Принятые классы (повторяются по файлам, перечислять каждый не буду):

- **Node-семантика пустой кодировки**: `Buffer.from(x, '')` и
  `hash.update(x, '')` — utf8; мутанты `'utf8' → ''` неотличимы
  (crypto-at-rest L93, backup-codes L58/78/79).
- **scrypt-дефолты**: `{N:16384,r:8,p:1}` совпадают с дефолтами Node —
  мутант `{}` эквивалентен (crypto-at-rest L81); параметры оставлены как
  документация намерения, оракул-тест их пинит.
- **Гонки в 1 мс на границах**: `expiresAt < new Date()` vs `<=`,
  `> STALE_MS` vs `>=`, `i < len` vs `<=` при NaN→0 в ToInt32 (jwt L281/
  L421, login-guard L51:36, safety-number L53).
- **Двойные guard'ы**: повторная проверка формы, которую уже делает
  вызываемый код (avatar-at-rest L49/L50, sanitize L56, backup-codes
  typeof-b, crypto-at-rest L115 → закрыто отдельным тестом на класс
  ошибки).
- **slice-идентичность**: `length > max` vs `>=` при `slice(0, max)`
  строки длины ≤ max (sanitize L71).
- **Симметричные фоллбеки**: dev-ключ/соль в crypto-at-rest видны только
  оракулу (тест есть); jwt-фоллбек закрыт env-тестом. Остались
  мутанты сообщений об ошибках (текст-советы) — косметика.
- **jsdom-окружение**: `typeof localStorage === 'undefined'`-ветки
  недостижимы в тестовом окружении (safety-number).
- **keyOf-симметрия**: toUpperCase/toLowerCase — обе стороны (запись и
  чтение) через одну функцию (login-guard L45).
- **Math.max с никогда-не-побеждающим аргументом**: `LOCKOUT_MS*2 < 24h`
  всегда (login-guard L42:27).
- **Лог-метаданные**: `console.warn`-строки/объекты, `Error.cause`,
  dead-присваивания (`familyId: ''` в decoded, jwt L262) — наблюдаемы
  только спаем, где это security-аудит (сделано), либо мертвы.

## Реестр долга (no coverage / низкий скор — кандидаты следующих итераций)

Приоритет по крипто-критичности:

1. **fe signal-skdm.ts** — 68 мутантов, 0%: SKDM (рассылка групповых
   ключей). Wasm-обвязка; тест по образцу signal-wasm-harness.
2. **fe signal-crypto.ts** — 92 no-cov + 61 выживший (20.8%): обвязка
   сессий (encrypt/decrypt/processPreKeyBundle/persist). Часть путей
   покрыта живым E2E, но быстрого regression-слоя нет.
3. **fe core/pqxdh.ts** — 97 no-cov (тест 42 строки): PQXDH-хендашейк.
4. **fe utils/bundle-converter.ts** — 19 мутантов, 0%: конвертер
   prekey-бандлов, вообще без тестов.
5. **fe core/x3dh.ts** — 60 no-cov + 33 выживших (71.6%).
6. **be jwt.ts DB-API** (verifyRefreshToken/revoke*/validate/
   getRefreshTokenInfo/getUserSessions — 131 no-cov): покрыты
   интеграционным сьютом (реальные БД) вне быстрого скоупа мутаций;
   при желании — дублирующие vi.mock-тесты как для ротации.
7. **be avatar-at-rest backfillAvatarEncryption** — 55 no-cov (DB-sweep).
8. **fe kyber.ts** — 36 no-cov; keystore — 25 выживших.

Инфраструктурная записка: полный `lib/signal/**` (runtime/init/protocol/
group/storage-остальное ~5.5k строк) в скоуп этой итерации не входил —
оркестрационные слои; крипто-ядро (x3dh/pqxdh/kyber/double-ratchet/
crypto/safety-number/skdm/keystore/bundle-converter) покрыто выше.

## Инциденты и грабли

- **npx-подход не работает для Stryker** (в отличие от jscpd): изоляция
  npx не видит typescript/vitest проекта. Решение — devDep (назван в
  Прил. Д свода, §4.1 соблюдён).
- **Порт 3101** был занят сиротами прошлой сессии (dist/server.js +
  vite preview от 08:14) — убиты, system-сьют прошёл.
- **npm audit**: 6 prod-уязвимостей (sharp/zod/fastify/fast-jwt/qs/
  ip-address) существовали ДО установки Stryker (проверено git stash) —
  свежие advisory после релиза build.25 (утром аудит был 0). Stryker
  добавил 2 dev-only moderate. Не входит в мутационную итерацию —
  вынесено владельцу: нужна отдельная итерация обновления зависимостей
  (мажоры = L3).
- Мутационный прогон поднимает env-чувствительные тесты (dev-фоллбеки
  секретов): тесты обязаны быть герметичны к отсутствию .env — все
  новые тесты это соблюдают (oracул-тесты вместо хардкода env).
