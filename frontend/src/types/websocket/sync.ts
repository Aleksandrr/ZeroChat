/**
 * P2P multi-device sync types — vector clocks, history transfer and the
 * two-phase invite/accept protocol. Decomposed from types/websocket.ts
 * (RULES.md §1.11).
 */

import type { WSMessage } from './base';

// ==================== P2P Multi-Device Sync Types ====================

// Vector Clock for causal ordering of events
export type VectorClock = Record<string, number>; // device_id -> sequence number

// Client -> Server: Request history from active device (new device sends this)
export interface WSSyncRequestPayload {
  requestingDeviceId: string;      // UUID of the requesting device
  requestingSignalDeviceId?: number; // Signal Protocol device ID (1-127) for encryption
  vectorClock: VectorClock;        // Current vector clock of the requesting device
  targetDeviceId?: string;         // For two-phase sync: specific device to request from
  requestingDeviceName?: string;   // Human-readable device name (from server)
}

export interface WSSyncRequest extends WSMessage {
  type: 'sync_request';
  payload: WSSyncRequestPayload;
}

// Client -> Server: Encrypted history response (active device sends this)
export interface WSSyncHistoryPayload {
  targetDeviceId: string;         // UUID of the target device to receive history
  senderDeviceId: string;         // UUID of the device sending history
  senderSignalDeviceId?: number | undefined;  // Signal Protocol device ID (1-127) for decryption
  encryptedHistory: string;       // Base64 encrypted history payload
  vectorClock: VectorClock;       // Updated vector clock after this sync
}

export interface WSSyncHistory extends WSMessage {
  type: 'sync_history';
  payload: WSSyncHistoryPayload;
}

// Client -> Server: Acknowledgment of sync completion
export interface WSSyncAckPayload {
  deviceId: string;            // UUID of the device acknowledging sync
  newVectorClock: VectorClock; // New vector clock after applying history
}

export interface WSSyncAck extends WSMessage {
  type: 'sync_ack';
  payload: WSSyncAckPayload;
}

// Server -> Client: Notification about device coming online
export interface WSDeviceOnlinePayload {
  userId: string;
  deviceId: string;           // UUID of the device that came online
  signalDeviceId: number;     // Signal Protocol device ID (1-127)
  deviceName?: string;        // Human-readable device name
}

export interface WSDeviceOnline extends WSMessage {
  type: 'device_online';
  payload: WSDeviceOnlinePayload;
}

// Encrypted history payload structure (for reference, not transmitted as-is)
// This is what gets encrypted inside encryptedHistory field
export interface WSEncryptedHistoryPayload {
  messages: {
    chatId: string;
    senderId: string;
    senderDeviceId: number;
    content: string;          // Already encrypted message content
    messageId: string;
    timestamp: number;
    messageType: number;
  }[];
  vectorClock: VectorClock;
}

// ==================== Two-Phase P2P Sync Types ====================

// Client -> Server: New device invites existing devices to sync
// Server forwards to all online devices of the same user
export interface WSSyncInvitePayload {
  invitingDeviceId: string;      // UUID of the new device requesting sync
  invitingDeviceName?: string | undefined;   // Human-readable device name (for UI)
  timestamp: number;             // When the invite was created
}

export interface WSSyncInvite extends WSMessage {
  type: 'sync_invite';
  payload: WSSyncInvitePayload;
}

// Client -> Server: Existing device accepts sync request
// Server forwards to the inviting device and sends sync_cancel to others
export interface WSSyncAcceptPayload {
  acceptingDeviceId: string;     // UUID of the device that will send history
  targetDeviceId: string;        // UUID of the new device (invite sender)
  timestamp: number;             // When the accept was created
}

export interface WSSyncAccept extends WSMessage {
  type: 'sync_accept';
  payload: WSSyncAcceptPayload;
}

// Server -> Client: Cancel sync invite
// Sent to all devices except the one that accepted
export interface WSSyncCancelPayload {
  invitingDeviceId: string;      // UUID of the device that sent the invite
  acceptedByDeviceId: string;    // UUID of the device that accepted
  reason: 'accepted' | 'timeout' | 'rejected' | 'no_devices';
}

export interface WSSyncCancel extends WSMessage {
  type: 'sync_cancel';
  payload: WSSyncCancelPayload;
}

// Client -> Server: Explicit rejection of sync request (optional)
export interface WSSyncRejectPayload {
  rejectingDeviceId: string;     // UUID of the device rejecting
  targetDeviceId: string;        // UUID of the inviting device
  timestamp: number;
}

export interface WSSyncReject extends WSMessage {
  type: 'sync_reject';
  payload: WSSyncRejectPayload;
}
