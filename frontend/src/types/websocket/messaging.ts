/**
 * WebSocket messaging types — 1:1 chat frames (handshake, messages, acks,
 * typing, presence, errors, receipts). Decomposed from types/websocket.ts
 * (RULES.md §1.11).
 */

import type { WSAttachment, WSMessage } from './base';

// ==================== Client → Server Messages ====================

// Handshake - WebSocket authentication
export interface WSHandshakePayload {
  token: string;
  deviceId?: number;
  platform?: string;
}

export interface WSHandshake extends WSMessage {
  type: 'handshake';
  payload: WSHandshakePayload;
}

// Message - Send encrypted message
export interface WSMessagePayload {
  chatId: string;
  content: string;  // Base64 encoded encrypted content
  recipientId: string;
  messageType: number;  // Signal message type (2=SignalMessage, 3=PreKeySignalMessage)
  replyTo?: string;
  attachments?: WSAttachment[];
}

export interface WSChatMessage extends WSMessage {
  type: 'message';
  payload: WSMessagePayload;
}

// Multi-Device Message Types (Sesame protocol)
// Each device gets its own encrypted copy
export interface WSEncryptedMessageForDevice {
  deviceId: number;        // Signal device ID (1-127)
  content: string;         // Base64 encrypted content for this device
  messageType: number;     // 2 = SignalMessage, 3 = PreKeyMessage
}

export interface WSMultiDeviceMessagePayload {
  chatId: string;
  recipientId: string;                              // Recipient user ID
  recipientMessages: WSEncryptedMessageForDevice[]; // Encrypted for each recipient device
  senderMessages?: WSEncryptedMessageForDevice[];   // Encrypted for sender's other devices (self-delivery)
  replyTo?: string;
  attachments?: WSAttachment[];
  metadata?: Record<string, unknown>; // Optional metadata (e.g., forwardedFrom)
  messageId: string; // Client-generated UUID for consistent message identification
}

export interface WSMultiDeviceMessage extends WSMessage {
  type: 'multi_message';
  payload: WSMultiDeviceMessagePayload;
}

// ACK - Acknowledgment of message receipt
export interface WSAckPayload {
  messageId: string;
  chatId?: string;
}

export interface WSAck extends WSMessage {
  type: 'ack';
  payload: WSAckPayload;
}

// Typing - Typing indicator
export interface WSTypingPayload {
  chatId: string;
  isTyping: boolean;
}

export interface WSTyping extends WSMessage {
  type: 'typing';
  payload: WSTypingPayload;
}

// Presence - Online/offline status
export interface WSPresencePayload {
  userId?: string;
  status: 'online' | 'offline' | 'away';
}

export interface WSPresence extends WSMessage {
  type: 'presence';
  payload: WSPresencePayload;
}

// ==================== Server → Client Messages ====================

// Delivered - Message delivered confirmation
export interface WSDeliveredPayload {
  messageId: string;
  chatId: string;
  deliveredAt: number;
}

export interface WSDelivered extends WSMessage {
  type: 'ack';
  payload: WSDeliveredPayload;
}

// Read - Message read confirmation
export interface WSReadPayload {
  messageId: string;
  chatId: string;
  readAt: number;
}

export interface WSRead extends WSMessage {
  type: 'ack';
  payload: WSReadPayload;
}

// Incoming message
export interface WSIncomingMessagePayload {
  chatId: string;
  content: string;
  senderId: string;
  senderDeviceId: number;
  messageId: string;
  timestamp: number;
  type: number;  // Signal message type (PreKey, Signal, SenderKey)
  replyTo?: string;
  attachments?: WSAttachment[];
}

export interface WSIncomingMessage extends WSMessage {
  type: 'message';
  payload: WSIncomingMessagePayload;
}

// Typing indicator from other users
export interface WSTypingIndicatorPayload {
  chatId: string;
  userId: string;
  isTyping: boolean;
}

export interface WSTypingIndicator extends WSMessage {
  type: 'typing';
  payload: WSTypingIndicatorPayload;
}

// Presence update from server
export interface WSPresenceUpdatePayload {
  userId: string;
  status: 'online' | 'offline' | 'away';
  lastSeen?: string;
}

export interface WSPresenceUpdate extends WSMessage {
  type: 'presence';
  payload: WSPresenceUpdatePayload;
}

// Error
export interface WSErrorPayload {
  code: number;
  message: string;
  details?: unknown;
}

export interface WSError extends WSMessage {
  type: 'error';
  payload: WSErrorPayload;
}

// Pong response
export interface WSPongPayload {
  latency: number;
}

export interface WSPong extends WSMessage {
  type: 'pong';
  payload: WSPongPayload;
}

// Session Sync - Notify other party about session state change (for retry handling)
export interface WSSessionSyncPayload {
  userId: string;
  deviceId: number;
  reason: 'session_refresh' | 'new_device' | 'retry_request';
}

export interface WSSessionSync extends WSMessage {
  type: 'session_sync';
  payload: WSSessionSyncPayload;
}

// Message Retry Request - Request sender to resend message with fresh session
export interface WSMessageRetryRequestPayload {
  originalMessageId: string;
  chatId: string;
  senderId: string;
  senderDeviceId: number;
  reason: 'decryption_failed';
}

export interface WSMessageRetryRequest extends WSMessage {
  type: 'message_retry';
  payload: WSMessageRetryRequestPayload;
}

// ==================== Mark as Read Types ====================

// Mark Read - Client requests to mark messages as read
export interface WSMarkReadPayload {
  chatId: string;
  messageIds?: string[];  // Optional: specific messages. If omitted, all unread in chat
}

export interface WSMarkRead extends WSMessage {
  type: 'mark_read';
  payload: WSMarkReadPayload;
}

// Read - Server notifies message author that messages were read
export interface WSReadEventPayload {
  chatId: string;
  readBy: string;        // userId who read the messages
  readAt: string;        // ISO timestamp
  messageIds: string[];  // Which messages were read
}

export interface WSReadEvent extends WSMessage {
  type: 'read';
  payload: WSReadEventPayload;
}

// Read Ack - Server acknowledges mark_read request
export interface WSReadAckPayload {
  chatId: string;
  markedCount: number;   // Number of messages marked as read
  readAt: string;        // ISO timestamp
  messageIds?: string[]; // IDs of marked messages (optional)
}

export interface WSReadAck extends WSMessage {
  type: 'read_ack';
  payload: WSReadAckPayload;
}

// ==================== Union Types ====================

export type ClientWSMessage = WSHandshake | WSChatMessage | WSAck | WSTyping | WSPresence | WSSessionSync | WSMessageRetryRequest | WSMarkRead;

export type ServerWSMessage =
  | WSDelivered
  | WSRead
  | WSIncomingMessage
  | WSTypingIndicator
  | WSPresenceUpdate
  | WSError
  | WSPong
  | WSReadEvent
  | WSReadAck;
