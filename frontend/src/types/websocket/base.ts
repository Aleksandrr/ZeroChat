/**
 * WebSocket base types — envelope, type union, attachments and helpers.
 * Decomposed from types/websocket.ts (RULES.md §1.11); public surface
 * preserved via the ../websocket barrel (directory index).
 */

// ==================== Base Types ====================

export interface WSMessage {
  type: WSMessageType;
  payload: unknown;
  timestamp: number;
  messageId: string;
}

export type WSMessageType =
  | 'handshake'
  | 'message'
  | 'ack'
  | 'typing'
  | 'presence'
  | 'ping'
  | 'pong'
  | 'error'
  | 'session_sync'
  | 'message_retry'
  | 'mark_read'
  | 'read'
  | 'read_ack'
  | 'multi_message'  // Multi-device message (Sesame protocol)
  // Favorites/Saved messages
  | 'favorites_message'      // Saved messages to self (multi-device)
  | 'favorites_ack'          // Acknowledgment for favorites message
  // P2P Multi-device sync
  | 'sync_request'    // Request history from active device
  | 'sync_history'    // Encrypted history response
  | 'sync_ack'        // Acknowledgment of sync completion
  | 'device_online'   // Notification about new device online
  | 'ready'           // Client is ready to receive pending messages
  // Two-phase P2P sync (invite/accept protocol)
  | 'sync_invite'     // New device invites existing devices to sync
  | 'sync_accept'     // Existing device accepts sync request
  | 'sync_cancel'     // Cancel sync invite (after accept or timeout)
  | 'sync_reject'    // Explicit rejection of sync request
  // Group chat messages
  | 'group_message'          // Encrypted group message (Sender Key)
  | 'group_key_update'       // Sender Key update notification
  | 'group_sync'             // Sync Sender Keys between devices
  | 'group_message_ack'      // Group message acknowledgment
  | 'sender_key_distribution_message'  // Sender Key distribution message (SKDM)
  | 'message_ack';           // Client → Server: ACK that a pending message was received + decrypted (server deletes the pending row)

// ==================== Shared Payload Shapes ====================

export interface WSAttachment {
  id: string;
  type: 'image' | 'file' | 'audio' | 'video';
  fileName?: string;
  size: number;
  mimeType: string;
  data?: string; // Base64 encrypted data (legacy inline path)
  contentHash?: string; // SHA-256 hash for deduplication
  /**
   * Streamed media channel (audit rec. P1-2): set for attachments that
   * travelled via POST /api/media. Only metadata goes in this
   * server-visible envelope — key/IV stay inside the encrypted content.
   */
  mediaId?: string;
}

// ==================== Utility Functions ====================

export function createWSMessage<T extends WSMessageType>(
  type: T,
  payload: unknown
): WSMessage {
  return {
    type,
    payload,
    timestamp: Date.now(),
    messageId: `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
  };
}

export function isWSMessageType(value: string): value is WSMessageType {
  return [
    'handshake',
    'message',
    'ack',
    'typing',
    'presence',
    'ping',
    'pong',
    'error',
    'session_sync',
    'message_retry',
    'mark_read',
    'read',
    'read_ack',
    'multi_message',
    'sync_request',
    'sync_history',
    'sync_ack',
    'device_online',
    'ready',
    'sync_invite',
    'sync_accept',
    'sync_cancel',
    'sync_reject',
    'group_message',
    'group_key_update',
    'group_sync',
    'group_message_ack',
  ].includes(value);
}
