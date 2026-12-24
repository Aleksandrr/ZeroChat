/**
 * LiveKit room-token fetch for group calls (membership-gated endpoint).
 * Extracted from GroupCallContext.tsx (RULES.md §1.11).
 */

import { t } from '@/i18n';

interface TokenResponse {
  success: boolean;
  data?: { token: string; url: string; room: string };
  error?: string;
}

/** POST /api/calls/livekit/token — membership-gated room token. */
export async function fetchLiveKitToken(chatId: string): Promise<{ token: string; url: string }> {
  const API_BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:3001/api';
  const { getAccessToken } = await import('@/services/auth');
  const res = await fetch(`${API_BASE_URL}/calls/livekit/token`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${getAccessToken()}`,
    },
    body: JSON.stringify({ chatId }),
  });
  const body = (await res.json().catch(() => null)) as TokenResponse | null;
  if (!res.ok || !body?.success || !body.data) {
    if (res.status === 503) {
      throw new Error(t('call.token.notConfigured'));
    }
    if (res.status === 403) {
      throw new Error(t('call.token.forbidden'));
    }
    throw new Error(t('call.token.failed'));
  }
  return { token: body.data.token, url: body.data.url };
}
