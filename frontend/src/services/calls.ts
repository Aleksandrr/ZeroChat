/**
 * Calls API — получение LiveKit-токена для комнаты звонка.
 *
 * POST /api/calls/token проверяет на сервере, что запрашивающий —
 * участник активного звонка (реестр call_*), и возвращает короткоживущий
 * JWT только на одну комнату этого звонка.
 *
 * @module services/calls
 */

import { t } from '@/i18n';
import { getAccessToken } from '@/services/auth/tokens';

const API_BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:3001/api';

export interface CallTokenResponse {
  token: string;
  url: string;
  roomName: string;
  identity: string;
  callType: 'audio' | 'video';
}

/**
 * Получить LiveKit-токен для входа в комнату звонка.
 *
 * Ошибки прокидываются наверх (CallManager завершит звонок и покажет
 * пользователю состояние «failed»): 401 — протух JWT-сессия,
 * 404 — звонок не найден/завершён, 503 — LiveKit не настроен на сервере.
 */
export async function fetchCallToken(callId: string): Promise<CallTokenResponse> {
  const accessToken = getAccessToken();
  const response = await fetch(`${API_BASE_URL}/calls/token`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
    },
    body: JSON.stringify({ callId }),
    credentials: 'include',
  });

  if (!response.ok) {
    let message = t('call.token.failedStatus', { status: response.status });
    try {
      const body = await response.json();
      if (body?.message) message = body.message;
    } catch {
      // не JSON — оставляем дефолтное сообщение
    }
    throw new Error(message);
  }

  const json = await response.json();
  const data = json?.data;
  if (!data?.token || !data?.url) {
    throw new Error(t('call.token.invalidResponse'));
  }
  return data as CallTokenResponse;
}
