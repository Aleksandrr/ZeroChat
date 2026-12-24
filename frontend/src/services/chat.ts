/**
 * ChatService
 * 
 * API сервис для чатов с методами:
 * - getChats() - получить все чаты пользователя
 * - getMessages() - получить сообщения чата (пагинация)
 * - createDirectChat() - создать 1:1 чат
 * - sendMessage() - отправить сообщение
 * - searchUsers() - поиск пользователей
 */

import { API_BASE_URL } from '@/lib/config/urls';
import { getAccessToken } from '@/services/auth';
import type { CreateGroupData, CreateGroupResponse, GroupInfo, InviteLinkResponse, JoinByInviteResponse } from '@/types';

import { ChatError } from './chat-errors';

// ==================== Configuration ====================



// ChatService lives in chat-service.ts (RULES.md §1.11 decomposition);
// ChatError lives in chat-errors.ts — both are re-exported here to keep
// this module's public surface stable.
export { ChatError } from './chat-errors';
export { ChatService, chatService } from './chat-service';


// ==================== Group Chat Methods ====================

/**
 * Create a group chat
 */
export async function createGroup(data: CreateGroupData): Promise<CreateGroupResponse> {
  const token = getAccessToken();
  
  const response = await fetch(`${API_BASE_URL}/chats/group`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token && { 'Authorization': `Bearer ${token}` }),
    },
    body: JSON.stringify(data),
  });

  if (!response.ok) {
    const error = await response.json().catch(() => ({ message: 'Failed to create group' }));
    throw new ChatError(error.message || 'Failed to create group', 'CREATE_GROUP_ERROR', response.status);
  }

  return response.json();
}

/**
 * Get group info by chat ID
 */
export async function getGroupInfo(chatId: string): Promise<GroupInfo> {
  const token = getAccessToken();
  
  const response = await fetch(`${API_BASE_URL}/chats/${chatId}/group-info`, {
    method: 'GET',
    headers: {
      'Content-Type': 'application/json',
      ...(token && { 'Authorization': `Bearer ${token}` }),
    },
  });

  if (!response.ok) {
    const error = await response.json().catch(() => ({ message: 'Failed to get group info' }));
    throw new ChatError(error.message || 'Failed to get group info', 'GET_GROUP_INFO_ERROR', response.status);
  }

  const result = await response.json();
  return result.data;
}

// REST-трио /chats/:chatId/participants* (POST/DELETE/PATCH) удалено
// (директива «вычищаем лишнее api», #63): управление участниками живёт
// на WS-командах participant.add/remove/role_update — REST-дубли не имел
// ни одного вызова из UI.

/**
 * Leave a group
 */
export async function leaveGroup(chatId: string): Promise<{ success: boolean; message: string }> {
  const token = getAccessToken();
  
  const response = await fetch(`${API_BASE_URL}/chats/${chatId}/leave`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token && { 'Authorization': `Bearer ${token}` }),
    },
  });

  if (!response.ok) {
    const error = await response.json().catch(() => ({ message: 'Failed to leave group' }));
    throw new ChatError(error.message || 'Failed to leave group', 'LEAVE_GROUP_ERROR', response.status);
  }

  return response.json();
}

/**
 * Create invite link for a group
 */
export async function createInviteLink(chatId: string, expiresInHours = 24): Promise<InviteLinkResponse> {
  const token = getAccessToken();
  
  const response = await fetch(`${API_BASE_URL}/chats/${chatId}/invite-link`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token && { 'Authorization': `Bearer ${token}` }),
    },
    body: JSON.stringify({ expiresInHours }),
  });

  if (!response.ok) {
    const error = await response.json().catch(() => ({ message: 'Failed to create invite link' }));
    throw new ChatError(error.message || 'Failed to create invite link', 'CREATE_INVITE_LINK_ERROR', response.status);
  }

  return response.json();
}


/**
 * Join group by invite code
 */
export async function joinByInvite(code: string): Promise<JoinByInviteResponse> {
  const token = getAccessToken();
  
  const response = await fetch(`${API_BASE_URL}/chats/invite/${code}`, {
    method: 'GET',
    headers: {
      'Content-Type': 'application/json',
      ...(token && { 'Authorization': `Bearer ${token}` }),
    },
  });

  if (!response.ok) {
    const error = await response.json().catch(() => ({ message: 'Failed to join group' }));
    // Код ошибки бэкенда (INVALID_INVITE / INVITE_EXPIRED / …) пробрасываем
    // наверх — экран инвайта различает «ссылка сгорела» и «не найдена».
    throw new ChatError(
      error.message || 'Failed to join group',
      error.code || 'JOIN_BY_INVITE_ERROR',
      response.status
    );
  }

  return response.json();
}
