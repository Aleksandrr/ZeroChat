/**
 * Multi-device P2P sync: vector clocks, requests/history/acks, two-phase invite payloads.
 *
 * Extracted from ws/types.ts (RULES.md §1.11).
 */

// ==================== Multi-Device Sync Types (P2P) ====================

// Vector Clock for causal ordering of events
export type VectorClock = Record<string, number>; // device_id -> sequence number

// Client -> Server: Request history from active device (new device sends this)
export interface SyncRequestPayload {
  requestingDeviceId: string;  // UUID of the requesting device
  vectorClock: VectorClock;    // Current vector clock of the requesting device
}

// Client -> Server: Encrypted history response (active device sends this)
export interface SyncHistoryPayload {
  targetDeviceId: string;       // UUID of the target device to receive history
  senderDeviceId: string;       // UUID of the device sending history
  senderSignalDeviceId?: number; // Signal Protocol device ID (1-127) for decryption
  encryptedHistory: string;     // Base64 encrypted history payload
  vectorClock: VectorClock;     // Updated vector clock after this sync
}

// Client -> Server: Acknowledgment of sync completion
export interface SyncAckPayload {
  deviceId: string;            // UUID of the device acknowledging sync
  newVectorClock: VectorClock; // New vector clock after applying history
}

// Server -> Client: Notification about device coming online
export interface DeviceOnlinePayload {
  userId: string;
  deviceId: string;           // UUID of the device that came online
  signalDeviceId: number;     // Signal Protocol device ID (1-127)
  deviceName?: string;        // Human-readable device name
}

// ==================== Two-Phase P2P Sync Types ====================

// Client -> Server: New device invites existing devices to sync
// Server forwards to all online devices of the same user
export interface SyncInvitePayload {
  invitingDeviceId: string;      // UUID of the new device requesting sync
  invitingDeviceName?: string;   // Human-readable device name (for UI)
  timestamp: number;             // When the invite was created
}

// Client -> Server: Existing device accepts sync request
// Server forwards to the inviting device and sends sync_cancel to others
export interface SyncAcceptPayload {
  acceptingDeviceId: string;     // UUID of the device that will send history
  targetDeviceId: string;        // UUID of the new device (invite sender)
  timestamp: number;             // When the accept was created
}

// Server -> Client: Cancel sync invite
// Sent to all devices except the one that accepted
export interface SyncCancelPayload {
  invitingDeviceId: string;      // UUID of the device that sent the invite
  acceptedByDeviceId: string;    // UUID of the device that accepted
  reason: 'accepted' | 'timeout' | 'rejected' | 'no_devices';
}

// Client -> Server: Explicit rejection of sync request (optional)
export interface SyncRejectPayload {
  rejectingDeviceId: string;     // UUID of the device rejecting
  targetDeviceId: string;        // UUID of the inviting device
  timestamp: number;
}

// Encrypted history payload structure (for reference, not transmitted as-is)
// This is what gets encrypted inside encryptedHistory field
export interface EncryptedHistoryPayload {
  messages: Array<{
    chatId: string;
    senderId: string;
    senderDeviceId: number;
    content: string;          // Already encrypted message content
    messageId: string;
    timestamp: number;
    messageType: number;
  }>;
  vectorClock: VectorClock;
}
