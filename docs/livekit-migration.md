# Миграция звонков на LiveKit SFU

> Дата: 2026-09-04. Заменяет чистый P2P WebRTC (mesh) на self-hosted SFU.
> Причина: надёжность (NAT-обход без своей TURN-инфраструктуры),
> масштабируемость (дорога к групповым звонкам), меньше клиентского
> кода (SDP/ICE-релей и его edge-cases удалены).

## До и после

| Аспект | P2P (было) | LiveKit SFU (стало) |
|---|---|---|
| Медиа-путь | браузер ↔ браузер (DTLS-SRTP) | браузер → SFU → браузер (DTLS-SRTP до SFU) |
| Сигналинг дозвона | WS: call_offer/answer/ice/end/reject/busy | WS: то же, MINUS call_ice (SDP/ICE больше не нужны) |
| Медиа-сессия | RTCPeerConnection в CallManager | комната `call_<callId>`, вход по JWT с бэкенда |
| ICE/TURN | STUN Google + TURN из env (не настроен) | внутри livekit-server (TURN опционально в конфиге) |
| Кто видит медиа | только два клиента | клиенты + self-hosted SFU (см. «Модель доверия») |
| Отказ P2P (симметричный NAT) | звонок не соединялся | работает через SFU |

## Поток звонка (после миграции)

```
A (звонящий)                       backend                        B (принимающий)
     │  WS call_offer ──────────────▶│ регистрирует звонок в реестре   │
     │                               │ (callId → caller/recipient)     │
     │                               │────────── WS call_offer ──────▶│ ринг
     │ getUserMedia (превью+разреш.) │                                 │
     │                               │◀───────── WS call_answer ──────│ (пользователь принял)
     │◀────── WS call_answer ────────│                                 │ getUserMedia
     │ HTTP POST /api/calls/token ──▶│ участник реестра? → JWT         │
     │◀── {token, url} ──────────────│                                 │
     │ room.connect(url, token)      │◀── POST /api/calls/token ──────│
     │ publish mic/cam               │────▶ {token, url} ─────────▶────│ room.connect
     │                               │                                 │ publish
     ▼                                                                 ▼
        медиа: A ──RTP──▶ livekit-server ──RTP──▶ B (и обратно)
```

Ключевые инварианты:

1. **Гонка токена**: звонящий заходит в комнату ТОЛЬКО после `call_answer`
   (к этому моменту `call_offer` уже обработан сервером и запись в реестре
   есть — иначе HTTP-запрос токена мог бы прийти раньше WS-регистрации).
2. **Токен — только участникам**: `POST /api/calls/token` проверяет
   `isCallParticipant(callId, userId)` по реестру; посторонним — 404
   (неразличим от несуществующего звонка, факт звонка не раскрывается).
3. **Скоуп токена**: одна комната, `roomJoin+canPublish+canSubscribe+canPublishData`,
   БЕЗ `roomCreate/roomAdmin/roomUpdateMetadata/roomRecord`. TTL 2ч.
4. **Идентичность**: `identity = userId__deviceId` (уникальность на случай
   двух устройств одного юзера — LiveKit разъединяет одинаковые identity),
   `metadata = {callId, userId, displayName, callType}`.
5. **Каскад-гард call_end сохранён**: `isRemoteEnded` не даёт зеркалить
   `call_end` туда-обратно; выход собеседника из комнаты (ParticipantDisconnected)
   завершает звонок локально даже если его браузер умер без `call_end`.

## Изменённые компоненты

### Backend
- `src/ws/call-registry.ts` (NEW) — реестр звонков, выделен из хендлеров;
  используется и WS-хендлерами, и токен-роутом. TTL 2ч, touch при выдаче токена.
- `src/services/livekit.ts` (NEW) — минтинг `AccessToken` (livekit-server-sdk);
  env читается в момент вызова (тестируемость).
- `src/routes/calls.ts` (NEW) — `POST /api/calls/token`, JWT-auth,
  rate-limit 30/мин, валидация реестра, username из БД.
- `src/ws/handler/handlers/call-handlers.ts` — реестр вынесен; SDP/ICE-релей
  удалён вместе с `handleCallIce`; `call_offer` регистрирует звонок ДО релея.
- `src/ws/types.ts`, `handler/helpers.ts`, `handler/index.ts` — `call_ice`
  и `CallIcePayload` удалены; `answer` в CallAnswerPayload опционален.
- `src/config/index.ts` — секция `livekit` (документация + дефолты).

### Frontend
- `src/lib/webrtc/CallManager.ts` (REWRITE) — тот же публичный API
  (startCall/acceptCall/handleAnswer→join/endCall/handleRemoteEnd/reject/
  toggleMute/toggleCamera/flipCamera), транспорт — `livekit-client` Room.
  Remote MediaStream пересобирается из подписок (UI-слой не менялся).
- `src/services/calls.ts` (NEW) — fetch токена.
- `src/contexts/CallContext.tsx` — подписки без `call_ice`; `call_answer`
  триггерит `handleAnswer()`; `chatId` теперь реально доезжает до сервера
  (раньше терялся — серверная проверка общности чата была мёртвой).
- `src/components/chat/CallOverlay.tsx` — FIX: скрытый медиа-sink для
  аудиозвонков (раньше remote-потоку некуда было подключаться — звука
  в аудиозвонках физически не было).
- `src/lib/webrtc/config.ts` — STUN/TURN-конфиг удалён (дело SFU),
  остались только media-constraints.

## Модель доверия (честно)

- **P2P**: сервер релеил только зашифрованный сигналинг; медиа (DTLS-SRTP)
  шло напрямую между клиентами — сервер медиа не видел.
- **SFU**: медиа терминируется на livekit-server (RTP расшифровывается
  на нём и перепаковывается подписчикам). Это цена надёжности NAT-обхода.
  Кто контролирует хост livekit — видит медиа. Документировано в DEPLOY.md.
- **E2EE-медиа** (insertable streams, LiveKit поддерживает) — следующий
  шаг: ключи согласуются клиентами через WS-шину, SFU видит только шифро-
  трафик. Не реализовано в этой итерации.
- Сигналинг дозвона и токены: JWT комнаты подписывается apiSecret,
  который живёт ТОЛЬКО на бэкенде; в браузер отдаётся готовый токен.

## Масштабирование

- Реестр звонков — in-memory (single-node). Репликация бэкенда за
  балансировщиком → реестр в Redis (структура уже изолирована в
  `call-registry.ts`, интерфейс не меняется).
- LiveKit multi-node: режим distributed (redis + конфиг `redis:`) —
  дверью открыта, конфиг один.
- TURN: выключен в дефолт-конфиге; включается при TLS-домене.

## Тестовое покрытие

- Backend unit (9): имя комнаты, креды, JWT-клеймы, TTL, чей-секрет не
  проходит верификацию — `src/services/__tests__/livekit.test.ts`.
- Backend integration (8): 401/400/503/404/200(caller+recipient)/
  touchCall/посторонний-404 — `src/routes/__tests__/calls.integration.test.ts`
  (минимальный Fastify-инстанс: `buildServer()` — синглтон на процесс).
- Frontend unit (15): дозвон/answer-join/идемпотентность/ring-timeout/
  remoteStream+active+таймер/mute/end/каскад-гарды/ParticipantDisconnected/
  network-disconnect — `src/lib/webrtc/__tests__/CallManager.test.ts`
  (livekit-client замокирован).
- Живая верификация: real livekit-server (dev-режим) + два браузера
  carol↔dave — аудио и видео звонок (см. worklog).
