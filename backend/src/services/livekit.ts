/**
 * LiveKit сервис — минтинг JWT-токенов доступа к комнатам звонков.
 *
 * Архитектура (после миграции с чистого P2P WebRTC):
 *   - Сигналинг «дозвона» (ring/accept/reject/busy/end) остаётся на
 *     WebSocket-шине (call_* события) — см. ws/handler/handlers/call-handlers.ts.
 *   - Медиа-транспорт переносится с mesh-P2P (RTCPeerConnection + SDP/ICE
 *     через WS-релэй) на LiveKit SFU: обе стороны заходят в комнату
 *     `call_<callId>` с токеном, выданным ЭТИМ сервисом.
 *
 * Токен выдаётся ТОЛЬКО участникам звонка из реестра (ws/call-registry.ts),
 * поэтому произвольный пользователь не может войти в чужую комнату.
 *
 * КРИПТОГРАФИЯ: LiveKit-токен подписывается HMAC-SHA256 (apiSecret) и
 * содержит grant только на ОДНУ комнату конкретного звонка.
 *
 * ИЗМЕНЕНИЕ МОДЕЛИ ДОВЕРИЯ (честная документация): при P2P медиа шло
 * DTLS-SRTP напрямую между клиентами и сервер его не видел. SFU терминирует
 * медиа на себе: self-hosted livekit-server РАЗВЁРТЫВАЕТ RTP-потоки
 * (видит расшифрованные медиа-данные). E2EE-медиа через insertable streams
 * — задел на будущее (LiveKit поддерживает, требует включения на клиенте).
 *
 * КОНФИГУРАЦИЯ (env, читается В МОМЕНТ вызова — не при импорте модуля —
 * чтобы тесты могли подменять переменные без трюков с реимпортом):
 *   LIVEKIT_URL        — ws(s):// адрес livekit-server для КЛИЕНТОВ
 *                        (напр. wss://livekit.example.com);
 *                        dev-дефолт: ws://localhost:7880
 *   LIVEKIT_API_KEY    — ключ проекта livekit-server
 *   LIVEKIT_API_SECRET — секрет проекта livekit-server
 */

import { AccessToken, type VideoGrant } from 'livekit-server-sdk';

/** Как долго токен позволяет ВОЙТИ в комнату (повторный вход после рестарта сети). */
const CALL_TOKEN_TTL_SECONDS = 2 * 60 * 60; // 2 часа

export interface LiveKitCredentials {
  apiKey: string;
  apiSecret: string;
  url: string;
}

export interface CallTokenParams {
  /** ID звонка (UUID из call_offer) — база имени комнаты. */
  callId: string;
  /** Уникальный identity участника в комнате (userId + суффикс устройства). */
  identity: string;
  /** userId — попадает в метаданные участника (для UI другой стороны). */
  userId: string;
  /** Отображаемое имя. */
  displayName: string;
  /** Тип звонка. */
  callType: 'audio' | 'video';
  /** Креды (передаются явно — в тестах свои, в проде из env). */
  creds: LiveKitCredentials;
  /** Опциональный TTL (сек) — тесты проверяют exp-claim. */
  ttlSeconds?: number;
}

export interface CallTokenGrant {
  token: string;
  roomName: string;
  url: string;
}

/**
 * Креды из окружения. env читается при вызове (см. докблок модуля).
 * null = LiveKit не настроен → звонки недоступны (503 на /api/calls/token).
 */
export function resolveLiveKitCredentials(): LiveKitCredentials | null {
  const apiKey = process.env['LIVEKIT_API_KEY'] ?? '';
  const apiSecret = process.env['LIVEKIT_API_SECRET'] ?? '';
  if (!apiKey || !apiSecret) return null;
  return {
    apiKey,
    apiSecret,
    url: process.env['LIVEKIT_URL'] ?? 'ws://localhost:7880',
  };
}

export function isLiveKitConfigured(): boolean {
  return resolveLiveKitCredentials() !== null;
}

/**
 * Имя комнаты LiveKit. Имена комнат допускают только буквы/цифры/подчёркивания,
 * поэтому из UUID-callId вырезаются дефисы.
 */
export function liveKitRoomName(callId: string): string {
  return `call_${callId.replace(/[^a-zA-Z0-9]/g, '')}`;
}

/**
 * Сминтить токен доступа к комнате звонка.
 *
 * Grants: вход строго в одну комнату, право публиковать и подписываться,
 * публикация data-каналов (будущие фичи: статусы, чат-в-звонке).
 * Запрещены: roomCreate/roomAdmin/roomRecord, обновление своих метаданных.
 */
export async function createCallToken(params: CallTokenParams): Promise<CallTokenGrant> {
  const roomName = liveKitRoomName(params.callId);

  const metadata = JSON.stringify({
    callId: params.callId,
    userId: params.userId,
    displayName: params.displayName,
    callType: params.callType,
  });

  const at = new AccessToken(params.creds.apiKey, params.creds.apiSecret, {
    identity: params.identity,
    name: params.displayName,
    metadata,
    ttl: params.ttlSeconds ?? CALL_TOKEN_TTL_SECONDS,
  });

  const grant: VideoGrant = {
    room: roomName,
    roomJoin: true,
    canPublish: true,
    canSubscribe: true,
    canPublishData: true,
    canUpdateOwnMetadata: false,
    hidden: false,
    recorder: false,
  };
  at.addGrant(grant);

  return {
    token: await at.toJwt(),
    roomName,
    url: params.creds.url,
  };
}
