/**
 * WS wire envelope: WSMessage and the WSMessageType union.
 *
 * Extracted from ws/types.ts (RULES.md §1.11).
 */

// ==================== WebSocket Types ====================

// Base Message Types
export interface WSMessage<T = unknown> {
  type: WSMessageType;
  payload: T;
  timestamp: number;
  id: string;
  messageId?: string;
}

export type WSMessageType =
  | 'auth' | 'prekey' | 'message' | 'ack' | 'error' | 'heartbeat'
  | 'handshake' | 'handshake_ack' | 'delivery' | 'typing' | 'presence'
  | 'session_sync' | 'message_retry'
  | 'mark_read' | 'read' | 'read_ack'
  | 'ping' | 'pong'
  | 'sync_event'  // New type for sync events
  | 'multi_message' // Multi-device message (Sesame protocol)
  | 'favorites_message' // Favorites/Saved messages (multi-device to self)
  // Multi-device sync (P2P between devices)
  | 'sync_request'    // Request history from active device
  | 'sync_history'    // Encrypted history response
  | 'sync_ack'        // Acknowledgment of sync completion
  | 'device_online'   // Notification about new device online
  | 'ready'           // Client is ready to receive pending messages
  | 'message_ack'     // Client confirms receipt + processing of pending message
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
  // Command Bus (unified command protocol)
  | 'command'        // Command message (P2P encrypted or server-mediated)
  | 'command_ack'    // Command acknowledgment
  | 'command_event'  // Command execution event (broadcast)
  | 'command_error'  // Command execution error
  // Call Signaling (LiveKit era: social layer only — ring/answer/reject/end/busy;
  // media rides LiveKit rooms, SDP/ICE exchange is gone)
  | 'call_offer'     // Caller → callee: start call
  | 'call_answer'    // Callee → caller: accept call
  | 'call_reject'    // Callee → caller: reject call
  | 'call_end'       // Either side: end call
  | 'call_busy'      // Callee → caller: already in a call
  // Unified LiveKit call signaling (social layer: ring/join/leave relay)
  | 'call_group_start' | 'call_group_join' | 'call_group_leave'
  | 'call_group_decline' | 'call_group_end';

// WebRTC Call Signaling
