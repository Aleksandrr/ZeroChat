/**
 * Auth API Module
 * 
 * Provides API functions for authentication: login, register, logout, refresh.
 * Uses token management from tokens.ts and HMAC signing from hmac.ts.
 * Uses TokenRefreshManager for proactive refresh and 401 handling.
 * 
 * SECURITY: Refresh token is stored in httpOnly cookie (not accessible to JS).
 * All requests use credentials: 'include' to send cookies.
 * 
 * @module auth/api
 */

import { API_BASE_URL } from '@/lib/config/urls';

// Request plumbing (token refresh, auth header, error mapping) lives in
// api-request.ts (RULES.md §1.11 decomposition).
import { handleError, request } from './api-request';
import {
  clearTokens,
  getAuthHeader,
  getDeviceId,
  setAccessToken,
} from './tokens';
import type {
  BackendAuthResponse,
  BackendKeysPublishResponse,
  BackendRefreshResponse,
  Device,
  LoginCredentials,
  RegisterData,
  SignalKeysPublishRequest,
} from './types';
import { AuthError } from './types';

// ==================== Auth API ====================

/**
 * Login user with credentials
 * NOTE: Uses direct fetch instead of request() to avoid auto-refresh on 401.
 * Login failures (wrong password) return 401, which should NOT trigger token refresh.
 */
export async function login(credentials: LoginCredentials): Promise<BackendAuthResponse> {
  const existingDeviceId = getDeviceId();

  const requestBody = existingDeviceId
    ? { ...credentials, deviceId: existingDeviceId }
    : credentials;

  // Direct fetch to avoid auto-refresh on 401 (wrong password should show actual error)
  const url = `${API_BASE_URL}/auth/login`;
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(requestBody),
    credentials: 'include',
  });

  if (!response.ok) {
    throw await handleError(response);
  }

  const data = await response.json() as BackendAuthResponse;

  // Save access token (refresh token is in httpOnly cookie)
  if (data.data?.accessToken) {
    setAccessToken(data.data.accessToken, data.data.deviceId);
  }

  return data;
}

/**
 * Get existing Signal deviceId from IndexedDB
 * Used to check if we have existing Signal keys before login
 */
export async function getExistingSignalDeviceId(): Promise<number | null> {
  try {
    const { getExistingDeviceId } = await import('@/lib/signal/storage');
    return await getExistingDeviceId();
  } catch {
    return null;
  }
}

/**
 * Server registration mode: 'invite' (default) or 'open'.
 * Public endpoint — lets the auth page render the invite-code field only
 * when the server actually requires it. Unreachable/legacy backend ->
 * 'open' (the register call itself would surface the real error).
 */
export async function getRegistrationMode(): Promise<'invite' | 'open'> {
  try {
    const response = await fetch(`${API_BASE_URL}/auth/registration-status`);
    if (!response.ok) return 'open';
    const data = (await response.json()) as { mode?: string };
    return data.mode === 'invite' ? 'invite' : 'open';
  } catch {
    return 'open';
  }
}

/**
 * Register new user
 * NOTE: Uses direct fetch instead of request() to avoid auto-refresh on 401/400.
 * Registration failures should show actual error, not "session expired".
 */
export async function register(data: RegisterData): Promise<BackendAuthResponse> {
  const url = `${API_BASE_URL}/auth/register`;
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(data),
    credentials: 'include',
  });

  if (!response.ok) {
    throw await handleError(response);
  }

  const result = await response.json() as BackendAuthResponse;

  // Save access token (refresh token is in httpOnly cookie)
  if (result.data?.accessToken) {
    setAccessToken(result.data.accessToken, result.data.deviceId);
  }

  return result;
}

/**
 * Logout user
 */
export async function logout(): Promise<void> {
  try {
    await request('/auth/logout', {
      method: 'POST',
      body: JSON.stringify({}),
    });
  } catch (error) {
    console.warn('[Auth] Logout request failed:', error);
  } finally {
    clearTokens();
  }
}

/**
 * Refresh access token
 * NOTE: This function uses direct fetch instead of request() to avoid infinite recursion.
 * If refresh fails with 401, we should NOT try to refresh again.
 * 
 * SECURITY: Refresh token is sent via httpOnly cookie automatically (credentials: 'include').
 * No need to read or send refresh token from JavaScript.
 */
export async function refreshTokens(): Promise<{ accessToken: string }> {
  // Direct fetch to avoid recursion with request()
  // Refresh token is sent via httpOnly cookie automatically
  const url = `${API_BASE_URL}/auth/refresh`;
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({}),
    credentials: 'include',
  });

  if (!response.ok) {
    throw new AuthError('Token refresh failed', 'REFRESH_FAILED', response.status);
  }

  const data = await response.json() as BackendRefreshResponse & {
    data?: {
      accessToken: string;
      expiresIn: number;
      tokenId: string;
    };
  };

  if (!data.data?.accessToken) {
    throw new AuthError('Invalid refresh response', 'INVALID_REFRESH_RESPONSE');
  }

  // Save new access token (refresh token is handled via httpOnly cookie)
  setAccessToken(data.data.accessToken);

  return { accessToken: data.data.accessToken };
}

/**
 * Get current user profile
 */
export async function getCurrentUser() {
  const response = await request<{ success: boolean; user: { id: string; username: string } }>('/auth/me');

  if (!response.success || !response.user) {
    throw new AuthError('Failed to get user profile', 'GET_USER_FAILED');
  }

  return response.user;
}

// Device availability check is now in src/services/device-check.ts
// Import from there to avoid circular dependencies with signal/storage

/**
 * Publish Signal Protocol keys to server
 *
 * SECURITY (P0-1): Replaced client-side HMAC signing with JWT-only
 * authentication. Previously this request carried an `X-Signature`
 * header derived from `VITE_HMAC_SECRET`, which was embedded in the
 * JS bundle and trivially recoverable from DevTools — allowing anyone
 * to forge publication requests on behalf of any user. The JWT in
 * `Authorization: Bearer` is now the sole authentication factor; any
 * additional HMAC the backend needs is derived server-side.
 */
export async function publishSignalKeys(keys: SignalKeysPublishRequest): Promise<BackendKeysPublishResponse> {
  // Build the payload inline (was previously `buildKeyPublicationPayload`
  // from hmac.ts — that helper was removed together with the master secret).
  const payload = JSON.stringify({
    deviceId: keys.deviceId,
    registrationId: keys.registrationId,
    identityKeyPub: keys.identityKey,
    signedPreKey: {
      id: keys.signedPreKey.id,
      pub: keys.signedPreKey.publicKey,
      sig: keys.signedPreKey.signature,
    },
    ecOneTimePreKeys: keys.preKeys.map(pk => ({
      id: pk.id,
      pub: pk.publicKey,
    })),
    pqLastResortPreKey: {
      id: keys.kyberPreKey.id,
      pub: keys.kyberPreKey.publicKey,
      sig: keys.kyberPreKey.signature,
    },
    popSignature: keys.popSignature,
  });
  const authHeader = getAuthHeader();

  const response = await fetch(`${API_BASE_URL}/keys/pqxdh/publish`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(authHeader ? { 'Authorization': authHeader } : {}),
    },
    body: payload,
  });

  if (!response.ok) {
    throw await handleError(response);
  }

  return response.json();
}

// ==================== Device Management ====================

/**
 * Unregister current device
 */
export async function unregisterDevice(): Promise<void> {
  const authHeader = getAuthHeader();
  const deviceId = getDeviceId();

  const response = await fetch(`${API_BASE_URL}/auth/unregister`, {
    method: 'DELETE',
    headers: {
      'Content-Type': 'application/json',
      ...(authHeader ? { 'Authorization': authHeader } : {}),
    },
    body: JSON.stringify({ deviceId }),
  });

  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(error.message || 'Failed to unregister device');
  }
}

/**
 * Get all user devices
 */
export async function getDevices(): Promise<Device[]> {
  const authHeader = getAuthHeader();

  const response = await fetch(`${API_BASE_URL}/users/me/devices`, {
    method: 'GET',
    headers: {
      'Content-Type': 'application/json',
      ...(authHeader ? { 'Authorization': authHeader } : {}),
    },
  });

  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(error.message || 'Failed to get devices');
  }

  const data = await response.json();
  if (Array.isArray(data)) return data;
  return (data as { data?: Device[]; devices?: Device[] }).data || (data as { devices?: Device[] }).devices || [];
}

/**
 * Delete specific device
 */
export async function deleteDevice(deviceId: string): Promise<void> {
  const authHeader = getAuthHeader();

  const response = await fetch(`${API_BASE_URL}/users/me/devices/${deviceId}`, {
    method: 'DELETE',
    headers: {
      'Content-Type': 'application/json',
      ...(authHeader ? { 'Authorization': authHeader } : {}),
    },
  });

  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(error.message || 'Failed to delete device');
  }
}

/**
 * Refresh device token - get a new JWT with a different deviceId
 */
export async function refreshDeviceToken(newDeviceId: string): Promise<{
  accessToken: string;
  deviceId: string;
}> {
  const response = await request<{
    success: boolean;
    accessToken: string;
    deviceId: string;
    message?: string;
  }>('/auth/refresh-device', {
    method: 'POST',
    body: JSON.stringify({ newDeviceId }),
  });

  if (!response.success) {
    throw new AuthError(response.message || 'Failed to refresh device token', 'REFRESH_DEVICE_FAILED');
  }

  // Save access token (refresh token is in httpOnly cookie)
  setAccessToken(response.accessToken, response.deviceId);

  return {
    accessToken: response.accessToken,
    deviceId: response.deviceId,
  };
}

// ==================== Prekey Manager (U10 / U11) ====================

/**
 * Fetch the server-side one-time prekey counts for a user.
 *
 * Returns `{ ecPreKeyCount, pqPreKeyCount }` — both are the number
 * of UNCONSUMED one-time prekeys the server is holding for this user
 * (across all their devices). Used by `usePrekeyManager` (U10) to
 * decide whether the pool has dropped below the 25% replenishment
 * threshold.
 *
 * Endpoint: `GET /keys/pqxdh/status/:userId` (JWT-only auth).
 */
export async function fetchPreKeyStatus(
  userId: string,
): Promise<{ ecPreKeyCount: number; pqPreKeyCount: number }> {
  const authHeader = getAuthHeader();
  const response = await fetch(`${API_BASE_URL}/keys/pqxdh/status/${encodeURIComponent(userId)}`, {
    method: 'GET',
    headers: {
      'Content-Type': 'application/json',
      ...(authHeader ? { 'Authorization': authHeader } : {}),
    },
  });

  if (!response.ok) {
    throw new Error(`Failed to fetch prekey status: ${response.status}`);
  }

  const json = (await response.json()) as {
    success?: boolean;
    data?: { ecPreKeyCount?: number; pqPreKeyCount?: number };
  };
  return {
    ecPreKeyCount: json.data?.ecPreKeyCount ?? 0,
    pqPreKeyCount: json.data?.pqPreKeyCount ?? 0,
  };
}

/**
 * Upload a batch of freshly-generated one-time EC + PQ prekeys to the
 * server (U10 — prekey replenishment). The server stores them in the
 * `OneTimePreKey` / `PqOneTimePreKey` tables and serves one per
 * bundle fetch until they're consumed.
 *
 * Endpoint: `POST /keys/pqxdh/one-time` (JWT-only auth).
 *
 * NOTE: The backend route still demands `X-Timestamp` / `X-Signature`
 * HMAC headers (see `back/src/routes/keys.ts`). The frontend removed
 * client-side HMAC in P0-1 (it was trivially recoverable from the JS
 * bundle), so this request will currently return 401 until the
 * backend is patched to accept JWT-only auth for this route. The
 * `usePrekeyManager` hook calls this best-effort and logs failures
 * without blocking — local prekeys are still generated + persisted,
 * so once the backend HMAC check is relaxed the upload will "just
 * work" without further frontend changes.
 */
export async function publishOneTimePreKeys(params: {
  deviceId: string;
  ecOneTimePreKeys?: { id: number; pub: string }[];
  pqOneTimePreKeys?: { id: number; pub: string; sig: string }[];
}): Promise<void> {
  const authHeader = getAuthHeader();
  const response = await fetch(`${API_BASE_URL}/keys/pqxdh/one-time`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(authHeader ? { 'Authorization': authHeader } : {}),
    },
    body: JSON.stringify({
      deviceId: params.deviceId,
      ecOneTimePreKeys: params.ecOneTimePreKeys,
      pqOneTimePreKeys: params.pqOneTimePreKeys,
    }),
  });

  if (!response.ok) {
    // Surface the status code so the caller can decide whether to log
    // silently (401 from the HMAC mismatch above) or escalate.
    const text = await response.text().catch(() => '');
    throw new Error(`publishOneTimePreKeys failed: ${response.status} ${text}`);
  }
}

/**
 * Publish a freshly-rotated signed prekey to the server (U11).
 *
 * There is no dedicated `/keys/pqxdh/signed-prekey` endpoint, so we
 * reuse the full `publishSignalKeys` call (which updates the SPK
 * AND re-publishes the identity + one-time prekeys). The caller is
 * expected to pass the existing identity + the new SPK. The
 * `ecOneTimePreKeys` / `pqOneTimePreKeys` arrays can be left empty —
 * the backend will then DELETE existing one-time prekeys (since the
 * publish route wipes them) — but `usePrekeyManager` always uploads
 * a fresh batch of one-time prekeys alongside the rotated SPK so the
 * server-side pool is replenished atomically with the SPK rotation.
 */
export async function publishSignedPreKeyRotation(params: {
  userId: string;
  /** Signal protocol deviceId (numeric, 1-127). NOT the session deviceId. */
  deviceId: number | null;
  registrationId: number;
  identityKey: string;
  signedPreKey: { id: number; publicKey: string; signature: string };
  kyberPreKey: { id: number; publicKey: string; signature: string };
  ecOneTimePreKeys?: { id: number; publicKey: string }[];
  pqOneTimePreKeys?: { id: number; publicKey: string; signature: string }[];
  /** Identity PoP: signature over the canonical challenge (lib/signal/pop.ts). */
  popSignature: string;
}): Promise<void> {
  await publishSignalKeys({
    userId: params.userId,
    deviceId: params.deviceId,
    registrationId: params.registrationId,
    identityKey: params.identityKey,
    preKeys: params.ecOneTimePreKeys ?? [],
    signedPreKey: params.signedPreKey,
    kyberPreKey: params.kyberPreKey,
    popSignature: params.popSignature,
  });
}