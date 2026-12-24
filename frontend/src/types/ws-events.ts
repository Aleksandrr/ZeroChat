/**
 * App-level WebSocket event types (the UI-facing WSEvent bus, distinct from
 * the wire-level frames in types/websocket). Decomposed from types/index.ts
 * (RULES.md §1.11).
 */

import type { MessageStatus, MessageType, UserStatus } from './core';

// ==================== WebSocket Types ====================

export interface OnlineStatus {
  userId: string;
  status: UserStatus;
  timestamp: string;
}

export type WSEventType =
  | 'message'
  | 'message_delivered'
  | 'message_read'
  | 'user_online'
  | 'user_offline'
  | 'typing'
  | 'chat_updated'
  | 'chat_deleted'
  | 'favorites_message'
  | 'favorites_message_ack'
  | 'NEW_MESSAGE'
  | 'MESSAGE_DELIVERED'
  | 'MESSAGE_READ'
  | 'USER_ONLINE'
  | 'USER_OFFLINE';

export interface WSEvent {
  type: WSEventType;
  payload: unknown;
  timestamp: string;
}

export interface WSNewMessagePayload {
  id: string;
  chatId: string;
  senderId: string;
  content: string;
  type: MessageType;
  status: MessageStatus;
  createdAt: string;
}

export interface WSFavoritesMessagePayload {
  id: string;
  chatId: string;
  senderId: string;
  senderDeviceId: number;
  content: string; // Base64 encoded encrypted content
  type: MessageType;
  status: MessageStatus;
  createdAt: string;
  // Multi-device delivery info
  targetDevices?: { deviceId: number; content: string; messageType: number }[];
}

export interface WSMessageStatusPayload {
  chatId: string;
  messageId: string;
  status: 'DELIVERED' | 'READ';
}

export interface WSPresencePayload {
  userId: string;
  status: UserStatus;
}
