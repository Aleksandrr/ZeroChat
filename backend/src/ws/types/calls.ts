/**
 * Call payloads: 1:1 WebRTC and unified LiveKit group calls.
 *
 * Extracted from ws/types.ts (RULES.md §1.11).
 */

export type CallType = 'audio' | 'video';

export interface CallOfferPayload {
  callId: string;
  recipientId: string;
  callerId: string;
  callerName: string;
  callType: CallType;
  chatId?: string;
  sdp?: string;  // SDP offer (optional — can be sent separately)
  /** iter58: true when the caller delivered an E2EE room key through the
   * Signal-encrypted chat channel — lets the callee fail-closed when the
   * key never arrives. The flag itself is metadata, not a secret. */
  e2ee?: boolean;
}

// ==================== Unified LiveKit call payloads ====================
// The server only relays the SOCIAL layer (ring/join/leave); media rides
// LiveKit rooms and the E2EE room key travels in Signal-encrypted content.

export interface CallGroupStartPayload {
  callId: string;
  chatId: string;
  callerId: string;
  callerName: string;
  callType: CallType;
}

export interface CallGroupJoinPayload {
  callId: string;
}

export interface CallGroupLeavePayload {
  callId: string;
}

export interface CallGroupDeclinePayload {
  callId: string;
}

export interface CallGroupEndPayload {
  callId: string;
  reason?: 'ended' | 'empty';
}

export interface CallAnswerPayload {
  callId: string;
  callerId: string;
  /**
   * SDP answer — legacy field. The LiveKit-era client accepts WITHOUT it
   * (media transport is negotiated by the SFU, not by SDP relay).
   */
  answer?: string;
}

export interface CallEndPayload {
  callId: string;
  reason?: 'ended' | 'rejected' | 'busy' | 'timeout' | 'failed';
}

// Auth Message Types
