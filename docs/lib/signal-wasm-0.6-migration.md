# @getmaapp/signal-wasm: миграция 0.2.x → 0.6.x

Источники:
- npm registry: https://registry.npmjs.org/@getmaapp/signal-wasm (версии 0.1.0 … 0.6.6)
- GitHub: https://github.com/getmaapp/signal-wasm
- CHANGELOG: https://raw.githubusercontent.com/getmaapp/signal-wasm/main/CHANGELOG.md
- Локально установленная версия: **0.6.6** (`package.json` требует `^0.6.0`,
  код-обёртка написана под **0.2.x**)

Хронология релизов (даты публикации):

| Версия | Дата | Важное |
|---|---|---|
| 0.2.0 | 2026-05-03 | Базовая модульная API, под которую написан код ZeroChat |
| 0.3.0 | 2026-07-17 | libsignal re-pin, публичная JS API не изменилась |
| 0.4.0 | 2026-07-17 | **BREAKING**: distributionId — только UUID-строки; ошибки — JS `Error` |
| 0.5.0 | 2026-07-25 | **BREAKING (minor)**: `serialize_master_key`; `log_to_console` убран из release; store-ошибки не глотаются |
| 0.6.0 | 2026-08-12 | **BREAKING (minor)**: `decryptMessage` → `WasmDecryptResult` |
| 0.6.6 | 2026-08-19 | Текущий latest; libsignal v0.101.0 |

## Breaking change №1: `decryptMessage` возвращает `WasmDecryptResult` (0.6.0)

Цитата из CHANGELOG 0.6.0:

> **BREAKING (minor)**: `decryptMessage` now returns **`WasmDecryptResult`**
> instead of `Uint8Array`. Getters: `plaintext: Uint8Array`,
> `kyberPreKeyId?: number`, `oneTimePreKeyId?: number`,
> `signedPreKeyId?: number`. … Migration: `const pt = await decryptMessage(...)`
> → `const { plaintext } = await decryptMessage(...)`, then tombstone any
> reported ids in your durable store.

Тип в `signal_wasm.d.ts` (проверено по установленному пакету):

```ts
export function decryptMessage(ciphertext: Uint8Array, message_type: number,
  sender: WasmProtocolAddress, local_address: WasmProtocolAddress,
  session_store: WasmInMemSessionStore, identity_store: WasmInMemIdentityKeyStore,
  prekey_store: WasmInMemPreKeyStore, signed_prekey_store: WasmInMemSignedPreKeyStore,
  kyber_prekey_store: WasmInMemKyberPreKeyStore): Promise<WasmDecryptResult>;
```

Дополнительно (0.6.0): сообщённые id поглощённых one-time prekeys нужно
«tombstone»-ить в персистентном хранилище, иначе использованный kyber-ключ
может быть «воскрешён» при следующей гидрации.

### Затронуто в ZeroChat

- `frontend/src/lib/signal/index.ts`:
  - метод класса `SignalProtocol.decryptMessage` (~стр. 762):
    `new TextDecoder().decode(decrypted)` → **TypeError в рантайме**;
  - модульная функция `decryptMessage` (~стр. 1609):
    `return { body: decrypted, type }` → `body` — объект, а не `Uint8Array`.
- `frontend/src/lib/__tests__/signal-wasm.test.ts` — 8 из 10 падений тестов
  (`new TextDecoder().decode(decrypted)`).
- `frontend/src/lib/sync/p2p-sync.ts:496` — вызывает фасадную функцию
  (чинится на уровне фасада).

### Правка

```ts
const result = await wasmModule!.decryptMessage(/* ... */);
const plaintext: Uint8Array =
  result instanceof Uint8Array ? result : result.plaintext;
```

Совместимо и со старой (Uint8Array), и с новой (WasmDecryptResult) API.

## Breaking change №2: distributionId обязан быть UUID (0.4.0)

Цитата из CHANGELOG 0.4.0:

> **BREAKING**: The internal `map_group_id` derivation (UUIDv5 hash of
> arbitrary group strings) is gone, with **no fallback**. … All
> `distributionId` parameters must now be **caller-minted UUID strings**;
> anything else is rejected with a `Generic`-coded validation error. Affected
> bindings: `createSenderKeyDistribution`, `encryptGroupMessage`,
> `InMemSenderKeyStore.export_sender_key`, `InMemSenderKeyStore.import_sender_key`.

### Затронуто в ZeroChat

`Chat.id` в Prisma — `@default(cuid())`, т.е. **не UUID**. Все вызовы
`createSenderKeyDistribution(localAddress, chatId, …)` и
`encryptGroupMessage(localAddress, chatId, …)` падают с
`Invalid distribution id (must be a UUID string)` → **групповое E2EE не
работает в продакшне**. Остальные 2 падения тестов — `'family-group-001'`
как distributionId.

### Правка

Детерминированно выводить UUID из chatId (RFC 4122 v5, SHA-1, фиксированный
namespace) — все участники группы получают одинаковый distributionId:

```ts
const DISTRIBUTION_NAMESPACE = '6ba7b810-9dad-11d1-80b4-00c04fd430c8'; // RFC4122 DNS ns (пример)

export async function deriveDistributionUuid(chatId: string): Promise<string> {
  const ns = uuidToBytes(DISTRIBUTION_NAMESPACE);
  const name = new TextEncoder().encode(chatId);
  const buf = new Uint8Array(16 + name.length);
  buf.set(ns, 0); buf.set(name, 16);
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-1', buf));
  hash[6] = (hash[6]! & 0x0f) | 0x50; // version 5
  hash[8] = (hash[8]! & 0x3f) | 0x80; // RFC variant
  return formatUuid(hash.subarray(0, 16));
}
```

`processSenderKeyDistribution`/`decryptGroupMessage` id не принимают
(читают из SKDM/шифртекста) — их менять не нужно.

## Верификация «библиотека не сломана»

Минимальный репро (`scripts/signal-wasm-repro.mjs` на Node 24, initSync):
`processPreKeyBundle` → `encryptMessage` (type=3) → `decryptMessage`
(`.plaintext` = 'Hello Bob!') — **проходит**. Тот же флоу внутри vitest/jsdom
(`inline-repro.test.ts`) — **проходит**. Вывод: 0.6.6 корректна, падения
тестов — 100% следствие двух breaking changes выше.

## Прочее из changelog, влияющее на проект

- 0.4.0: ошибки — настоящие JS `Error` с полем `code`
  (`NoSenderKeyState`, `DuplicatedMessage`, `UntrustedIdentity`,
  `InvalidKyberPreKeyId`, `Generic`, 0.5.0 добавил `InvalidPreKeyId`,
  `InvalidSignedPreKeyId`, 0.6.0 — `ReusedKyberBaseKey`).
- 0.5.0: `verifySafetyNumber` deprecated в пользу
  `verifyScannableFingerprint` (кросс-перспективная проверка QR);
  добавлены `signWithIdentityKey` / `verifyIdentitySignature`.
- 0.6.6: добавлены `ratchet_key_of_ciphertext` и
  `session_current_ratchet_key_matches` (протокол retry-request) — пригодится
  для message_retry.
- Kyber1024 (не FIPS-203 ML-KEM) — wire type 0x08, pk=1568+1, ct=1568.
  Константы в `pqxdh.ts` корректны.
