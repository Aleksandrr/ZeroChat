/**
 * Group chat (SenderKey) message and key-distribution payloads.
 *
 * Extracted from ws/types.ts (RULES.md §1.11).
 */

import type { WSAttachment } from './messaging.js';

// ==================== Group Chat Message Types ====================

/**
 * Client -> Server: Send encrypted group message (Sender Key)
 * The message is encrypted with Sender Key and broadcast to all group members
 */
export interface GroupMessagePayload {
  chatId: string;                    // Group chat ID
  senderUserId: string;              // Sender's user ID
  senderDeviceId: string;           // Sender's device UUID
  content: string;                   // Base64 encrypted message content (Sender Key)
  messageId: string;                 // Unique message ID
  senderKeyId?: string;             // Optional: which sender key was used
  replyTo?: string;                  // Optional: message being replied to
  attachments?: WSAttachment[];     // Optional: attachments
  senderKeyDistribution?: string;    // Optional: Base64-encoded SKDM for other members
  metadata?: Record<string, unknown>; // Additional metadata (e.g., forwardedFrom)
}

/**
 * Server -> Client: Incoming encrypted group message
 */
export interface GroupMessageIncomingPayload {
  chatId: string;
  content: string;                   // Base64 encrypted message content
  senderUserId: string;
  senderDeviceId: string;
  messageId: string;
  timestamp: number;
  senderKeyId?: string;
  replyTo?: string;
  attachments?: WSAttachment[];
  senderKeyDistribution?: string;    // Optional: Base64-encoded SKDM from sender
}

/**
 * Client -> Server: Request to update Sender Key
 * Sent when: member leaves/joins, group admin changes
 */
export interface GroupKeyUpdateRequestPayload {
  chatId: string;                    // Group chat ID
  requestingUserId: string;          // User requesting the update
  requestingDeviceId: string;        // Device requesting the update
  reason: 'member_joined' | 'member_left' | 'admin_changed' | 'manual_request';
}

/**
 * Server -> Client: Sender Key has been updated
 * All group members receive this notification
 */
export interface GroupKeyUpdatePayload {
  chatId: string;
  senderUserId: string;              // Who generated the new key
  senderDeviceId: string;             // Which device generated the key
  senderKeyId: string;                // New sender key ID
  senderKey: string;                  // Base64 encoded Sender Key material (encrypted for each member)
  reason: 'member_joined' | 'member_left' | 'admin_changed';
}

/**
 * Client -> Server: Sync Sender Keys between user's own devices
 * Used for multi-device sync of group Sender Keys
 */
export interface GroupSyncPayload {
  chatId: string;                    // Group chat ID
  senderUserId: string;              // User whose keys these are
  senderKeyId: string;               // Sender key ID
  senderKey: string;                 // Base64 encoded Sender Key material
  senderKeySignature?: string;       // Optional: signature of sender key
  /**
   * C4 (signature-key storage): Optional signing-key material. When
   * present, the server persists them (encrypting the private key at
   * rest) so other devices can verify Sender Key signatures without
   * an extra round-trip. When absent, the server stores empty
   * strings and logs a warning — signature verification must then
   * happen via the SKDM channel (client responsibility).
   */
  signatureKeyPub?: string;          // Base64 public signing key
  signatureKeyPriv?: string;         // Base64 private signing key (encrypted at rest by server)
}

/**
 * Server -> Client: Acknowledge group message receipt
 */
export interface GroupMessageAckPayload {
  messageId: string;
  chatId: string;
  status: 'received' | 'delivered';
}

/**
 * Client <-> Server: Sender Key Distribution Message (SKDM)
 * Used to distribute Sender Key material to new group members
 */
export interface SenderKeyDistributionPayload {
  chatId: string;                      // Group chat ID
  senderUserId: string;                // User who owns the Sender Key
  senderDeviceId: number;              // Device that generated the distribution
  receiverUserId: string;              // Target user receiving the SKDM
  receiverDeviceId: number;            // Target device receiving the SKDM
  distributionId: string;              // Unique ID for this distribution
  message: string;                     // Base64 encoded encrypted SKDM
}
