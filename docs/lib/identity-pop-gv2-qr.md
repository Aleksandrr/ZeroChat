# Identity PoP · GV2-приватные группы · QR safety numbers (1.3.0 build 27)

Кэш знаний по трём фичам директивы владельца 2026-12-23 («Вот эти три вещи
надо реализовать»). Здесь — контракты и решения, которые обязаны сохраняться
при любых будущих правках. Реализация: `backend/src/services/identity-pop.ts`,
`backend/src/services/chat-groups.ts` + WS-слой participants,
`frontend/src/lib/signal/signal-qr.ts` + UI.

---

## 1. Identity Proof-of-Possession (PoP)

### Угроза

До фичи `POST /keys/pqxdh/publish` принимал любую пара
`identityKeyPub + signedPreKey`, удовлетворяющую форме: подписи
никогда не проверялись сервером. Аутентифицированный атакующий мог
зарегистрировать чужой (например, скопированный из утёкшего бандла)
identity-ключ, которым сам не владеет: пиры, шифрующие на такой ключ,
получали «чёрную дыру» (расшифровать не может никто), а TOFU-состояние
отравлялось у всех, кто фетчил фейковый бандл.

### Контракт канонического челленджа

Клиент обязан подписать XEdDSA-подписью identity-приватного ключа РОВНО
эти байты (UTF-8 pipe-конкатенация):

```
zc-pop-v1|<userId>|<deviceId-or-empty>|<identityKeyPubBase64>|<signedPreKeyPubBase64>
```

- `zc-pop-v1` — тег доменного разделения (`POP_CHALLENGE_VERSION`);
- `userId` — из JWT, НЕ из payload (сервер подставляет аутентифицированное
  значение — подменить нельзя);
- `deviceId` — из payload как есть; `null`/`undefined` → пустая строка
  (никаких `'null'`-строк!);
- поля ключей — литеральные base64-строки payload; никакой нормализации.

Детерминизм = statelessness: нет таблицы nonce, нет окна replay. Повтор
того же publish с той же подписью идемпотентен (это и так контракт
publish-роута); переиспользовать подпись для ДРУГОГО ключа нельзя —
материал ключей внутри подписанных байт.

### Поверхность верификации (сервер, Node + signal-wasm)

Тот же самый wasm-билд, что и в браузере (`@getmaapp/signal-wasm`
0.109.1), поднимается в Node через `initSync({ module: new
WebAssembly.Module(bytes) })` — сигнатуры побитово совместимы с
клиентским `signWithIdentityKey` (XEdDSA поверх X25519, 64 байта).

1. `popSignature` — подпись над каноническим челленджем;
2. `signedPreKey.sig` — libsignal подписывает ПУБЛИЧНЫЕ БАЙТЫ SPK
   identity-ключом; сервер проверяет над ровно этими байтами
   (эмпирически сверено с `generateSignedPreKey`);
3. `pqLastResortPreKey.sig` / `pqOneTimePreKeys[].sig` — тот же паттерн
   для Kyber-prekeys (подпись над байтами kyber public key).

Все провалы — **403** с различимыми кодами (легитимный клиент отличает
«клиент слишком старый» от «ключевой материал не сходится»):

| Код | Смысл |
|---|---|
| `POP_MISSING` | `popSignature` отсутствует (клиент < 1.3.0) |
| `POP_INVALID` | подпись не сходится с опубликованным identity-ключом |
| `SPK_SIGNATURE_INVALID` | `signedPreKey.sig` не сходится |

### Гочас

- `initSync` принимает object-форму с `WebAssembly.Module`, НЕ Buffer —
  wasm-bindgen-глю деконструирует объект.
- `verifyScannableFingerprint` (см. §3) на мусорных байтах БРОСАЕТ
  исключение, а не возвращает false — всегда try/catch.
- Ленивый singleton `ensureWasm()` — WASM поднимается при первом
  publish/fetch, ошибки инициализации кешируются.

---

## 2. GV2-приватные группы (Signal GroupsV2-style)

### Модель данных (Prisma, миграция `20261223093237_add_gv2_private_groups`)

- `ChatBan { chatId, userId, bannedById, reason?, bannedAt }`,
  `@@unique([chatId, userId])` — бан-лист группы;
- `ChatUser.status: MemberStatus` — `ACTIVE | PENDING`;
- `Chat.attributesAccess: AccessLevel`,
  `Chat.memberAddAccess: AccessLevel`,
  `Chat.inviteLinkAccess: InviteLinkAccess`.

```
enum AccessLevel     { OWNER_ONLY, ADMIN_AND_OWNER, ALL_MEMBERS }
enum InviteLinkAccess{ ADMIN_AND_OWNER, ALL_MEMBERS, DISABLED }
```

Дефолты: attributes/memberAdd = `ADMIN_AND_OWNER`, inviteLink =
`ADMIN_AND_OWNER`. Зеркалируют `GroupsV2 AccessControl.AccessRequired`.

### Жизненный цикл pending-участника

`participant.add` (по правиле `memberAddAccess`) создаёт участника со
статусом `PENDING` + системное сообщение `system.participant_invited`.
Приглашённый видит `PendingInviteBanner` (композер заблокирован) и:

- `participant.accept` → `ACTIVE`, системное `system.participant_joined`;
- `participant.decline` → участник удаляется, `system.participant_left`.

Баны: `participant.ban` (OWNER/ADMIN) пишет `ChatBan`, кикает из
активных, рвёт групповую сессию шифрования (Sender Key), пишет
`system.participant_left`; `participant.unban` снимает бан
(`system.participant_unbanned`). Бан-лист проверяется на ВСЕХ путях
входа: accept, join по инвайт-ссылке, прямое добавление.

### Критичное правило доставки

**ВСЕ пути доставки (group/call/media/key/scheduled/isChatParticipant/
chat-queries) фильтруют `status: 'ACTIVE'`.** PENDING-участник не
получает ничего из трафика группы. Любой новый путь доставки обязан
наследовать этот фильтр — это контракт, а не оптимизация.

### Инвайт-ссылки

`DELETE /api/chats/:id/invite-link` — revoke (ссылка мертва, поля
обнуляются), `POST /api/chats/:id/invite-link/reset` — новый код.
Право — `inviteLinkAccess`; `DISABLED` запрещает и создание, и вход
по ссылке (бан-лист всё равно проверяется).

### Фронтенд

`gv2-commands.ts`, `Gv2AdminSections.tsx`, `PendingInviteBanner.tsx` —
**lazy**-чанки (бюджет initial JS). Композер гейтится по
`myStatus === 'PENDING'`. Системные сообщения участников идут через
общий `persistSystemMessage` (ws-command-event).

---

## 3. QR safety numbers

### Контракт

- `generateSafetyNumberFull()` → `{ displayable, scannable }`:
  60 десятичных цифр (12 групп по 5) + бинарный scannable-fingerprint
  моей стороны пары;
- QR рендерится из `scannable`-байт (`lib/qr/qr-render.ts` → SVG);
  собеседник сканирует камерой (BarcodeDetector, jsQR-фолбэк) и его
  клиент скармливает байты в `verifyScannedSafetyNumber(scannable)`;
- успешная свара → `markContactVerified` (перекрёстная TOFU-верификация).

### Гочас

- `qrcode-generator` принимает **latin1-строку**, не Uint8Array —
  иначе `charCodeAt` падает на многобайтовых; конвертация байт→latin1
  обязательна;
- верификация чужого QR: сравниваются ДВЕ стороны fingerprint (моя +
  контакта) — `verifyScannableFingerprint` бросает исключение на
  мусорных байтах (ловить, мапить в «QR не распознан»);
- модуль `signal-qr.ts` — lazy (чанк SafetyNumberDialog), импортирует
  только runtime-биндинги из `signal-runtime`, без store-доступа —
  иначе бандж-бюджет.

---

## 4. Бюджет бандла (кап 204 KB gzip, §1.11)

Три фичи добавили кода; компенсация: `CallManager` переведён на lazy
динамический импорт внутри `CallContext` useEffect. Итог:
**203.8 KB ≤ 204**. Правило: любая новая фича с тяжёлым импортом
обязана либо идти lazy-чанком, либо компенсироваться в той же итерации.
