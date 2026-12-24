/**
 * User Service
 *
 * Manages user profile operations including updating display name.
 */

import { t } from '@/i18n';
import { API_BASE_URL } from '@/lib/config/urls';
import type { User } from '@/types';

import { getAccessToken } from './auth/tokens';
// ==================== Configuration ====================


// ==================== Types ====================

export interface UserUpdateData {
  username?: string | undefined;
  displayName?: string | undefined;
  /**
   * Avatar system: new avatar as a data-URI, or null to clear.
   * undefined = leave unchanged (field is not sent).
   */
  avatar?: string | null | undefined;
  /**
   * Privacy (feature: privacy): server-enforced flags. The toggles in
   * Settings → Privacy persist through here; undefined = not sent.
   */
  readReceipts?: boolean | undefined;
  showOnlineStatus?: boolean | undefined;
}

export interface UserServiceError {
  message: string;
  code: string;
}

export class UserApiError extends Error {
  code: string;
  statusCode?: number | undefined;

  constructor(message: string, code: string, statusCode?: number) {
    super(message);
    this.name = 'UserApiError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

// ==================== Request Helper ====================

async function request<T>(endpoint: string, options: RequestInit = {}): Promise<T> {
  const url = `${API_BASE_URL}${endpoint}`;
  const token = getAccessToken();

  const hasBody = options.body !== undefined && options.body !== null;
  const headers: Record<string, string> = {
    ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
    ...((options.headers as Record<string, string>) || {}),
  };

  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  try {
    const response = await fetch(url, {
      ...options,
      headers,
      credentials: 'include',
    });

    if (!response.ok) {
      throw await handleError(response);
    }

    const text = await response.text();
    return text ? JSON.parse(text) : ({} as T);
  } catch (error) {
    if (error instanceof UserApiError) throw error;
    if (error instanceof TypeError && error.message.includes('fetch')) {
      throw new UserApiError(
        t('errors.network'),
        'NETWORK_ERROR'
      );
    }
    throw error;
  }
}

async function handleError(response: Response): Promise<UserApiError> {
  const statusCode = response.status;
  let message = t('errors.unknown');
  let code = 'UNKNOWN_ERROR';

  try {
    const errorData = await response.json();
    message = errorData.detail || errorData.title || errorData.message || message;
    code = errorData.type?.split('/').pop() || code;
  } catch {
    const errorMessages: Record<number, { message: string; code: string }> = {
      400: { message: t('errors.badRequest'), code: 'BAD_REQUEST' },
      401: { message: t('errors.sessionExpired'), code: 'UNAUTHORIZED' },
      403: { message: t('errors.forbidden'), code: 'FORBIDDEN' },
      404: { message: t('errors.notFound'), code: 'NOT_FOUND' },
      429: { message: t('errors.rateLimit'), code: 'RATE_LIMITED' },
      500: { message: t('errors.internal'), code: 'INTERNAL_ERROR' },
    };
    const errorInfo = errorMessages[statusCode];
    if (errorInfo) {
      message = errorInfo.message;
      code = errorInfo.code;
    }
  }

  return new UserApiError(message, code, statusCode);
}

// ==================== API Functions ====================

/**
 * Update current user's profile
 */
export async function updateProfile(updates: UserUpdateData): Promise<User> {
  const response = await request<{ success: boolean; data: User }>('/users/me', {
    method: 'PATCH',
    body: JSON.stringify(updates),
  });

  if (!response.success || !response.data) {
    throw new UserApiError('Failed to update profile', 'UPDATE_FAILED');
  }

  return response.data;
}

// ==================== Export ====================

export const userService = {
  updateProfile,
};

export default userService;
