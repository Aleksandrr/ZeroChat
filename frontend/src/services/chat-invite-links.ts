/**
 * GV2 private groups (feature 2026-12-23) — invite-link lifecycle calls.
 *
 * Split out of services/chat.ts: these two functions are consumed ONLY by
 * the lazily-mounted GroupChatInfo, so keeping them here keeps them out of
 * the initial bundle (bundle-budget compensation, RULES.md §10.2).
 */

import { API_BASE_URL } from '@/lib/config/urls';
import { getAccessToken } from '@/services/auth';
import type { InviteLinkResponse } from '@/types';

import { ChatError } from './chat-errors';

/**
 * GV2 (feature 2026-12-23): revoke the invite link — the old URL stops
 * working immediately. Same access gate as creation (inviteLinkAccess).
 */
export async function revokeInviteLink(chatId: string): Promise<void> {
  const token = getAccessToken();

  const response = await fetch(`${API_BASE_URL}/chats/${chatId}/invite-link`, {
    method: 'DELETE',
    headers: {
      'Content-Type': 'application/json',
      ...(token && { 'Authorization': `Bearer ${token}` }),
    },
  });

  if (!response.ok) {
    const error = await response.json().catch(() => ({ message: 'Failed to revoke invite link' }));
    throw new ChatError(error.message || 'Failed to revoke invite link', 'REVOKE_INVITE_LINK_ERROR', response.status);
  }
}

/**
 * GV2 (feature 2026-12-23): rotate the invite link — revoke the old code
 * and mint a fresh one in one call.
 */
export async function resetInviteLink(chatId: string, expiresInHours = 24): Promise<InviteLinkResponse> {
  const token = getAccessToken();

  const response = await fetch(`${API_BASE_URL}/chats/${chatId}/invite-link/reset`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token && { 'Authorization': `Bearer ${token}` }),
    },
    body: JSON.stringify({ expiresInHours }),
  });

  if (!response.ok) {
    const error = await response.json().catch(() => ({ message: 'Failed to reset invite link' }));
    throw new ChatError(error.message || 'Failed to reset invite link', 'RESET_INVITE_LINK_ERROR', response.status);
  }

  return response.json();
}
