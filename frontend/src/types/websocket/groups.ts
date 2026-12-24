/**
 * Group chat message types — Sender Key messages, key updates, group sync
 * and SKDM distribution. Decomposed from types/websocket.ts (RULES.md §1.11).
 */

import type { WSAttachment, WSMessage } from './base';

// ==================== Group Chat Message Types ====================

/**
 * Client -> Server: Send encrypted group message (Sender Key)
 * The message is encrypted with Sender Key and broadcast to all group members
 */
export interface WSGroupMessagePayload {
  chatId: string;                    // Group chat ID
  senderUserId: string;              // Sender's user ID
  senderDeviceId: string;           // Sender's device UUID
  content: string;                   // Base64 encrypted message content (Sender Key)
  messageId: string;                 // Unique message ID
  senderKeyId?: string;              // Optional: which sender key was used
  replyTo?: string;                  // Optional: message being replied to
  attachments?: WSAttachment[];     // Optional: attachments
  metadata?: Record<string, unknown>;    // Optional metadata (e.g., forwardedFrom)
}

export interface WSGroupMessage extends WSMessage {
  type: 'group_message';
  payload: WSGroupMessagePayload;
}

/**
 * Server -> Client: Incoming encrypted group message
 */
export interface WSGroupMessageIncomingPayload {
  chatId: string;
  content: string;                   // Base64 encrypted message content
  senderUserId: string;
  senderDeviceId: string;
  messageId: string;
  timestamp: number;
  senderKeyId?: string;
  replyTo?: string;
  attachments?: WSAttachment[];
  senderKeyDistribution?: string;   // Base64-encoded SKDM from sender
  unreadCount?: number;             // From backend - source of truth
  isPending?: boolean;              // Flag for pending/offline messages
  isSelfDelivery?: boolean;         // Flag for self-delivery (sender's other devices)
  metadata?: Record<string, unknown>;    // Optional metadata (e.g., forwardedFrom)
}

export interface WSGroupMessageIncoming extends WSMessage {
  type: 'group_message';
  payload: WSGroupMessageIncomingPayload;
}

/**
 * Client -> Server: Request to update Sender Key
 * Sent when: member leaves/joins, group admin changes
 */
export interface WSGroupKeyUpdateRequestPayload {
  chatId: string;                    // Group chat ID
  requestingUserId: string;          // User requesting the update
  requestingDeviceId: string;        // Device requesting the update
  reason: 'member_joined' | 'member_left' | 'admin_changed' | 'manual_request';
}

export interface WSGroupKeyUpdateRequest extends WSMessage {
  type: 'group_key_update';
  payload: WSGroupKeyUpdateRequestPayload;
}

/**
 * Server -> Client: Sender Key has been updated
 * All group members receive this notification
 */
export interface WSGroupKeyUpdatePayload {
  chatId: string;
  senderUserId: string;              // Who generated the new key
  senderDeviceId: string;             // Which device generated the key
  senderKeyId: string;                // New sender key ID
  senderKey: string;                  // Base64 encoded Sender Key material (encrypted for each member)
  reason: 'member_joined' | 'member_left' | 'admin_changed';
}

export interface WSGroupKeyUpdate extends WSMessage {
  type: 'group_key_update';
  payload: WSGroupKeyUpdatePayload;
}

/**
 * Client -> Server: Sync Sender Keys between user's own devices
 * Used for multi-device sync of group Sender Keys
 */
export interface WSGroupSyncPayload {
  chatId: string;                    // Group chat ID
  senderUserId: string;              // User whose keys these are
  senderKeyId: string;               // Sender key ID
  senderKey: string;                 // Base64 encoded Sender Key material
  senderKeySignature?: string;       // Optional: signature of sender key
}

export interface WSGroupSync extends WSMessage {
  type: 'group_sync';
  payload: WSGroupSyncPayload;
}

/**
 * Server -> Client: Acknowledge group message receipt
 */
export interface WSGroupMessageAckPayload {
  messageId: string;
  chatId: string;
  status: 'received' | 'delivered';
}

export interface WSGroupMessageAck extends WSMessage {
  type: 'group_message_ack';
  payload: WSGroupMessageAckPayload;
}

/**
 * Client <-> Server: Sender Key Distribution Message (SKDM)
 * Used to distribute Sender Key material to new group members
 */
export interface WSSenderKeyDistributionPayload {
  chatId: string;                      // Group chat ID
  senderUserId: string;                // User who owns the Sender Key
  senderDeviceId: number;              // Device that generated the distribution
  receiverUserId: string;              // Target user receiving the SKDM
  receiverDeviceId: number;            // Target device receiving the SKDM
  distributionId: string;              // Unique ID for this distribution
  message: string;                     // Base64 encoded encrypted SKDM
}

export interface WSSenderKeyDistributionMessage extends WSMessage {
  type: 'sender_key_distribution_message';
  payload: WSSenderKeyDistributionPayload;
}
