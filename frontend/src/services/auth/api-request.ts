/**
 * Auth API request plumbing.
 *
 * Authenticated fetch wrapper with single-retry token refresh on 401 and
 * HTTP error mapping. Decomposed from services/auth/api.ts (RULES.md §1.11).
 *
 * SECURITY: Refresh token is stored in httpOnly cookie (not accessible to JS).
 * All requests use credentials: 'include' to send cookies.
 */

import { t } from '@/i18n';
import { API_BASE_URL } from '@/lib/config/urls';

import { TokenRefreshManager } from './token-refresh';
import { clearTokens, getAccessToken } from './tokens';
import { AuthError, NetworkError } from './types';

// ==================== Token Refresh Helper ====================

/**
 * Get refreshed token using TokenRefreshManager
 * Handles queue automatically to prevent race conditions
 */
export async function getRefreshedToken(): Promise<string> {
  const manager = TokenRefreshManager.getInstance();
  const result = await manager.forceRefresh();
  
  if (result.success && result.accessToken) {
    return result.accessToken;
  }
  
  throw new AuthError(t('errors.sessionExpired'), 'SESSION_EXPIRED', 401);
}
// ==================== Request Helper ====================

/**
 * Make authenticated API request with automatic token refresh
 */
export async function request<T>(
  endpoint: string,
  options: RequestInit = {}
): Promise<T> {
  const url = `${API_BASE_URL}${endpoint}`;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((options.headers as Record<string, string>) || {}),
  };

  const token = getAccessToken();
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  try {
    console.log('[request] Making request to:', endpoint);
    const response = await fetch(url, {
      ...options,
      headers,
      credentials: 'include',
    });

    console.log('[request] Response status:', response.status, 'for endpoint:', endpoint);

    // Handle 401 - try to refresh token once (with queue to prevent race condition)
    // Refresh token is sent via httpOnly cookie automatically
    if (response.status === 401) {
      console.log('[request] Got 401, attempting token refresh...');
      try {
        const newToken = await getRefreshedToken();
        console.log('[request] Token refresh succeeded, retrying request...');
        headers['Authorization'] = `Bearer ${newToken}`;
        const retryResponse = await fetch(url, {
          ...options,
          headers,
          credentials: 'include',
        });

        console.log('[request] Retry response status:', retryResponse.status);

        if (!retryResponse.ok) {
          throw handleError(retryResponse);
        }

        return retryResponse.json();
      } catch (refreshError) {
        console.error('[request] Token refresh failed:', refreshError);
        clearTokens();
        throw new AuthError(t('errors.sessionExpired'), 'SESSION_EXPIRED', 401);
      }
    }

    if (!response.ok) {
      throw handleError(response);
    }

    const text = await response.text();
    return text ? JSON.parse(text) : ({} as T);
  } catch (error) {
    if (error instanceof AuthError) throw error;
    if (error instanceof TypeError && error.message.includes('fetch')) {
      throw new NetworkError(t('errors.network'));
    }
    throw error;
  }
}

/**
 * Handle HTTP error response
 */
export async function handleError(response: Response): Promise<AuthError> {
  const statusCode = response.status;
  let message = t('errors.unknown');
  let code = 'UNKNOWN_ERROR';

  try {
    const errorData = await response.json();
    message = errorData.message || message;
    code = errorData.code || code;

    if (errorData.errors && Array.isArray(errorData.errors) && errorData.errors.length > 0) {
      message = `${message}: ${errorData.errors.join('; ')}`;
    }
    // Invite-only registration: friendly Russian message for the auth page.
    if (code === 'INVITE_REQUIRED') {
      message = t('errors.inviteRequired');
    }
  } catch {
    const errorMessages: Record<number, { message: string; code: string }> = {
      400: { message: t('errors.badRequest'), code: 'BAD_REQUEST' },
      401: { message: t('errors.unauthorized'), code: 'UNAUTHORIZED' },
      403: { message: t('errors.forbidden'), code: 'FORBIDDEN' },
      404: { message: t('errors.notFound'), code: 'NOT_FOUND' },
      409: { message: t('errors.conflict'), code: 'CONFLICT' },
      422: { message: t('errors.validation'), code: 'VALIDATION_ERROR' },
      429: { message: t('errors.rateLimit'), code: 'RATE_LIMIT' },
      500: { message: t('errors.internal'), code: 'INTERNAL_ERROR' },
    };

    const mapped = errorMessages[statusCode];
    if (mapped) {
      message = mapped.message;
      code = mapped.code;
    }
  }

  return new AuthError(message, code, statusCode);
}
