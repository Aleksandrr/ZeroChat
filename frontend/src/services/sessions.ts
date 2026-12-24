/**
 * Sessions service (privacy audit P1-4).
 *
 * Обёртка над API активных сессий (refresh-токенов):
 * - GET    /api/auth/sessions           — список сессий (isCurrent-маркер)
 * - DELETE /api/auth/sessions/:sessionId — отозвать одну сессию
 *
 * Панель настроек Безопасность → Активные сессии раньше была заглушкой
 * (opacity-50 без обработчика) при готовом бэкенде — этот сервис + панель
 * закрывают пробел.
 *
 * @module services/sessions
 */

import { t } from '@/i18n';
import { API_BASE_URL } from '@/lib/config/urls';

import { getAccessToken } from './auth/tokens';

export interface ActiveSession {
  /** ID refresh-токена (сессии). */
  id: string;
  /** deviceId сессии (для связи с устройствами). */
  deviceId: string | null;
  createdAt: string;
  expiresAt: string;
  /** Имя устройства (enrichment с бэкенда). */
  deviceName: string | null;
  /** Тип устройства: desktop / mobile / web... */
  deviceType: string | null;
  /** Последняя активность устройства. */
  lastSeen: string | null;
  /** Текущая ли это сессия (совпадает deviceId из JWT). */
  isCurrent: boolean;
}

export interface ActiveSessionsResponse {
  success: boolean;
  sessions: ActiveSession[];
}

export interface RevokeSessionResponse {
  success: boolean;
  message?: string;
}

export class SessionsError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly statusCode?: number,
  ) {
    super(message);
    this.name = 'SessionsError';
  }
}

async function request<T>(endpoint: string, method: 'GET' | 'DELETE' = 'GET'): Promise<T> {
  const url = `${API_BASE_URL}${endpoint}`;
  const token = getAccessToken();
  const headers: Record<string, string> = {};
  if (token) headers['Authorization'] = `Bearer ${token}`;

  try {
    const response = await fetch(url, { method, headers, credentials: 'include' });
    if (!response.ok) throw await handleError(response);
    const text = await response.text();
    return text ? (JSON.parse(text) as T) : ({} as T);
  } catch (error) {
    if (error instanceof SessionsError) throw error;
    if (error instanceof TypeError && error.message.includes('fetch')) {
      throw new SessionsError(t('errors.network'), 'NETWORK_ERROR');
    }
    throw error;
  }
}

async function handleError(response: Response): Promise<SessionsError> {
  const statusCode = response.status;
  let message = t('errors.unknown');
  let code = 'UNKNOWN_ERROR';
  try {
    const data = (await response.json()) as { message?: string };
    if (data.message) message = data.message;
    code = `HTTP_${statusCode}`;
  } catch {
    if (statusCode === 401) {
      message = t('errors.sessionExpired');
      code = 'UNAUTHORIZED';
    } else if (statusCode === 404) {
      message = t('errors.notFound');
      code = 'NOT_FOUND';
    }
  }
  return new SessionsError(message, code, statusCode);
}

/** Список активных сессий пользователя. */
export async function getActiveSessions(): Promise<ActiveSessionsResponse> {
  return request<ActiveSessionsResponse>('/auth/sessions');
}

/** Отозвать одну сессию (завершить вход на удалённом устройстве). */
export async function revokeSession(sessionId: string): Promise<RevokeSessionResponse> {
  return request<RevokeSessionResponse>(`/auth/sessions/${sessionId}`, 'DELETE');
}
