/**
 * Account API — удаление аккаунта (аудит приватности P0-1, итерация #56).
 *
 * DELETE /api/users/me { password } — транзакционный каскад на сервере
 * (профиль, устройства, Signal-ключи, приватные чаты, трансфер владения
 * группами, медиа-блобы, сессии). Требует подтверждения паролем.
 *
 * @module services/account
 */

import { getAccessToken } from '@/services/auth/tokens';

const API_BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:3001/api';

/**
 * Удалить аккаунт текущего пользователя.
 *
 * Ошибки прокидываются наверх с сообщением сервера:
 * 400 — пароль не передан, 401 — неверный пароль, 403 — системный аккаунт.
 */
export async function requestAccountDeletion(password: string): Promise<void> {
  const accessToken = getAccessToken();
  const response = await fetch(`${API_BASE_URL}/users/me`, {
    method: 'DELETE',
    headers: {
      'Content-Type': 'application/json',
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
    },
    body: JSON.stringify({ password }),
    credentials: 'include',
  });

  if (!response.ok) {
    let message = `HTTP ${response.status}`;
    try {
      const body = await response.json();
      if (body?.message) message = body.message;
    } catch {
      // не JSON — оставляем дефолт
    }
    throw new Error(message);
  }
}
