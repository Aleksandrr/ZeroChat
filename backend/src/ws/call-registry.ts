/**
 * Call Registry — общий in-memory реестр активных 1:1-звонков.
 *
 * Выделен из call-handlers.ts, чтобы ОДИН источник истины
 * «кому разрешено получить media-токен для звонка X» использовали
 * одновременно:
 *   - WS-хендлеры сигналинга (валидация «отправитель = участник»);
 *   - HTTP-роут выдачи LiveKit-токенов (routes/calls.ts).
 *
 * Жизненный цикл записи:
 *   call_offer  → registerCall()      (звонок зарегистрирован, идёт дозвон)
 *   token issue → touchCall()         (продлевает окно повторного входа)
 *   call_end / call_reject / call_busy → removeCall()
 *   TTL-sweep   → sweepStaleCalls()   (мёртвые записи от несостоявшихся звонков)
 *
 * МАСШТАБИРОВАНИЕ: реестр живёт в процессе одного node-инстанса. Если
 * бэкенд размазан по нескольким репликам за балансировщиком, WS-соединение
 * и HTTP-запрос токена могут попасть в разные реплики — тогда реестр
 * следует перевести в Redis (см. docs/livekit-migration.md).
 */

import type { CallType } from './types.js';

export interface ActiveCall {
  /** Кто инициировал звонок. */
  callerId: string;
  /** Кому звонят. */
  recipientId: string;
  /** Тип звонка (для метаданных LiveKit-токена). */
  callType: CallType;
  /** Последняя активность (регистрация или выдача токена), ms epoch. */
  createdAt: number;
}

const activeCalls = new Map<string, ActiveCall>();

/**
 * Горизонт жизни записи. Привязан к «окну повторного входа»: после
 * разрыва сети клиент может перевыпросить токен и вернуться в комнату.
 * 2 часа покрывают и длинный звонок, и реконнект.
 */
export const ACTIVE_CALL_TTL_MS = 2 * 60 * 60 * 1000;

export function registerCall(callId: string, call: ActiveCall): void {
  activeCalls.set(callId, call);
}

export function getCall(callId: string): ActiveCall | undefined {
  return activeCalls.get(callId);
}

export function removeCall(callId: string): void {
  activeCalls.delete(callId);
}

/** Участвует ли пользователь в звонке (звонящий или принимающий). */
export function isCallParticipant(callId: string, userId: string): boolean {
  const call = activeCalls.get(callId);
  if (!call) return false;
  return call.callerId === userId || call.recipientId === userId;
}

/** Продлить окно жизни записи (вызывается при каждой выдаче токена). */
export function touchCall(callId: string): void {
  const call = activeCalls.get(callId);
  if (call) call.createdAt = Date.now();
}

/** Вычистить просроченные записи (вызывается при каждом новом call_offer). */
export function sweepStaleCalls(): void {
  const now = Date.now();
  for (const [callId, call] of activeCalls) {
    if (now - call.createdAt > ACTIVE_CALL_TTL_MS) {
      activeCalls.delete(callId);
    }
  }
}
