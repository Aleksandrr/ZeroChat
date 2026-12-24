/**
 * Client messaging: auth/handshake/prekeys, message envelopes, acks, errors, delivery status, typing/presence, mark-as-read.
 *
 * Extracted from ws/types.ts (RULES.md §1.11).
 */

export interface AuthPayload {
  accessToken: string;
  deviceId: string;
}

export interface HandshakePayload {
  token: string;
  deviceId?: string;
  platform?: string;
  language?: string;
}

// PreKey Message Types
export interface PreKeyPayload {
  chatId: string;
  recipientId: string;
  recipientDeviceId: number;
  preKeyBundle: {
    registrationId: number;
    identityKey: string;
    signedPreKeyId: number;
    signedPreKey: string;
    signedPreKeySignature: string;
    preKeyId: number;
    preKey: string;
    kyberPreKeyId: number;
    kyberPreKey: string;
    kyberPreKeySignature: string;
  };
}

// Chat Message Types (legacy - single device)
export interface MessagePayload {
  chatId: string;
  content: string;
  recipientId: string;
  recipientDeviceId: number;
  messageType: number;
  replyTo?: string;
  attachments?: WSAttachment[];
}

// Multi-Device Message Types (Sesame protocol)
// Each device gets its own encrypted copy
export interface EncryptedMessageForDevice {
  deviceId: number;        // Signal device ID (1-127)
  content: string;         // Base64 encrypted content for this device
  messageType: number;     // 2 = SignalMessage, 3 = PreKeyMessage
}

export interface MultiDeviceMessagePayload {
  chatId: string;
  recipientId: string;                              // Recipient user ID
  recipientMessages: EncryptedMessageForDevice[];   // Encrypted for each recipient device
  senderMessages?: EncryptedMessageForDevice[];     // Encrypted for sender's other devices (self-delivery)
  replyTo?: string;
  attachments?: WSAttachment[];
  metadata?: Record<string, unknown>; // Additional metadata (e.g., forwardedFrom)
  messageId?: string; // Client-generated UUID for consistent message identification
}

// Favorites Message Types (Saved Messages)
// For favorites chat, recipient is the sender themselves
// No echo to sending device - local echo handled by client
export interface FavoritesMessagePayload {
  chatId: string;
  messages: EncryptedMessageForDevice[];   // Encrypted for each device
  replyTo?: string;
  attachments?: WSAttachment[];
  messageId?: string; // Client-generated UUID for consistent message identification
}

export interface WSAttachment {
  id: string;
  type: string;
  size: number;
  mimeType: string;
  encryptionKey?: string;
  /**
   * Streamed media reference (audit rec. P1-2): when the attachment
   * travelled through POST /api/media instead of inline base64, this
   * unguessable id lets the server bind the object to the chat (first
   * reference wins, owner-only) for participant download access.
   * NOTE: there is deliberately NO media key field here — the AES-GCM
   * key must only ever exist inside the Signal-encrypted message
   * content, never in this server-visible envelope.
   */
  mediaId?: string;
}

// ACK Message Types
export interface AckPayload {
  messageId: string;
  chatId?: string;
  status: 'received' | 'read' | 'processed';
}

// Error Message Types
export interface ErrorPayload {
  code: number | string;  // number для legacy кодов, string для именованных ошибок (STORAGE_QUOTA_EXCEEDED)
  message: string;
  messageId?: string;
  details?: unknown;
}

// Storage Quota Error Details
export interface StorageQuotaErrorDetails {
  code: 'STORAGE_QUOTA_EXCEEDED';
  usedBytes: number;
  maxBytes: number;
  availableBytes: number;
  percentUsed: number;
  requiredBytes?: number;  // Сколько байт требуется для текущей операции
}

// WebSocket Error Codes
export const WSErrorCode = {
  STORAGE_QUOTA_EXCEEDED: 'STORAGE_QUOTA_EXCEEDED',
  PAYLOAD_TOO_LARGE: 'PAYLOAD_TOO_LARGE',
  PAYLOAD_SIZE_MISMATCH: 'PAYLOAD_SIZE_MISMATCH',
  RATE_LIMIT_EXCEEDED: 'RATE_LIMIT_EXCEEDED',
} as const;

// File rate limit error details
export interface FileRateLimitErrorDetails {
  code: 'RATE_LIMIT_MESSAGES' | 'RATE_LIMIT_BYTES';
  retryAfter: number; // seconds until retry
  currentMessages: number;
  currentBytes: number;
  limitMessages: number;
  limitBytes: number;
}

// Payload size error details
export interface PayloadSizeErrorDetails {
  code: 'PAYLOAD_TOO_LARGE' | 'PAYLOAD_SIZE_MISMATCH';
  declaredSize?: number;
  actualSize: number;
  maxSize: number;
}

// Delivery Status Types
export interface DeliveryStatusPayload {
  messageId: string;
  chatId: string;
  status: 'sent' | 'delivered' | 'read' | 'failed';
  deviceId?: number | string; // Can be numeric signalDeviceId or UUID
  timestamp: number;
}

// Typing Indicator Types
export interface TypingPayload {
  chatId: string;
  isTyping: boolean;
}

// Presence Types
export interface PresencePayload {
  userId: string;
  status: 'online' | 'offline' | 'away';
  lastSeen?: string;
}

// Authenticated Device (from auth module)
export interface AuthenticatedDevice {
  id: string;
  deviceId: string;        // UUID для идентификации устройства
  signalDeviceId: number; // Signal Protocol device ID (1-127)
  name: string;
  type: string;
  userId: string;
  username: string;
  isActive: boolean;
}

// Session Sync Message Types
export interface SessionSyncPayload {
  userId: string;
  deviceId: number;
  reason: 'session_refresh' | 'new_device' | 'retry_request';
}

// Message Retry Request Types
export interface MessageRetryPayload {
  originalMessageId: string;
  chatId: string;
  senderId: string;
  senderDeviceId: number;
  reason: 'decryption_failed';
}

// ==================== Sync Event Types ====================

export interface SyncEventPayload {
  eventId: string;
  type: 'upsert' | 'delete' | 'tombstone';
  entityType: 'message' | 'chat' | 'contact' | 'device' | 'profile';
  entityId: string;
  timestamp: number;
  vectorClock: Record<string, number>; // Vector clock for causal ordering
  encryptedPayload?: string; // Encrypted payload for sensitive data
  metadata?: Record<string, unknown>; // Additional metadata about the event
}

// ==================== Mark-as-Read Types ====================

// Client -> Server: Mark messages as read
export interface MarkReadPayload {
  chatId: string;
  messageIds?: string[]; // Optional: specific messages. If omitted, all unread in chat
}

// Server -> Client: Read event notification (to message authors)
export interface ReadEventPayload {
  chatId: string;
  readBy: string;        // userId who read the messages
  readAt: string;         // ISO timestamp
  messageIds: string[];   // Which messages were read
}

// Server -> Client: Acknowledgment to the marking client
export interface ReadAckPayload {
  chatId: string;
  markedCount: number;    // Number of messages marked as read
  unreadCount: number;    // Current unread count (should be 0 after reading)
  readAt: string;         // ISO timestamp
  messageIds: string[];   // IDs of marked messages
}
