/**
 * Group Call Registry — in-memory state of active GROUP calls (LiveKit SFU).
 *
 * Mirrors the 1:1 ActiveCall registry in call-handlers.ts, but tracks
 * multi-party state: the chat the call belongs to, who initiated it, and
 * which members announced themselves via `call_group_join`.
 *
 * The registry powers three things:
 *   1. Signaling validation — the sender of `call_group_*` messages must be
 *      a member of the call's chat; only the initiator may end the call
 *      for everyone (`call_group_end`).
 *   2. The "active call" REST lookup (GET /api/calls/livekit/active) —
 *      late joiners who open a chat with an ongoing call get a Join hint.
 *   3. Auto-ending calls whose last participant has left (reason 'empty').
 *
 * Like the 1:1 registry, this is per-process in-memory state. If the server
 * restarts mid-call, the LiveKit room itself keeps working (it is the real
 * source of truth for media); the registry gracefully degrades —
 * join/leave announcements are relayed without registry context, and the
 * active-call lookup reports nothing until the next `call_group_start`.
 */

import type { CallType } from './types.js';

export interface GroupCallParticipant {
  userId: string;
  username: string;
  joinedAt: number;
}

export interface ActiveGroupCall {
  callId: string;
  chatId: string;
  chatName: string | null;
  callerId: string;
  callerName: string;
  callType: CallType;
  participants: Map<string, GroupCallParticipant>;
  createdAt: number;
  lastActivityAt: number;
}

const activeGroupCalls = new Map<string, ActiveGroupCall>();

/** Calls with no activity for this long are swept (ring + call lifetime bound). */
const GROUP_CALL_TTL_MS = 4 * 60 * 60 * 1000; // 4 hours

/** Remove calls that have seen no activity for TTL_MS. */
export function sweepStaleGroupCalls(): void {
  const now = Date.now();
  for (const [callId, call] of activeGroupCalls) {
    if (now - call.lastActivityAt > GROUP_CALL_TTL_MS) {
      activeGroupCalls.delete(callId);
    }
  }
}

export function registerGroupCall(info: {
  callId: string;
  chatId: string;
  chatName: string | null;
  callerId: string;
  callerName: string;
  callType: CallType;
}): ActiveGroupCall {
  const now = Date.now();
  const call: ActiveGroupCall = {
    ...info,
    participants: new Map([
      [info.callerId, { userId: info.callerId, username: info.callerName, joinedAt: now }],
    ]),
    createdAt: now,
    lastActivityAt: now,
  };
  activeGroupCalls.set(info.callId, call);
  return call;
}

export function getGroupCall(callId: string): ActiveGroupCall | undefined {
  const call = activeGroupCalls.get(callId);
  if (call) call.lastActivityAt = Date.now();
  return call;
}

/** Find the active call of a chat (one group call per chat at a time). */
export function getActiveGroupCallByChat(chatId: string): ActiveGroupCall | undefined {
  sweepStaleGroupCalls();
  for (const call of activeGroupCalls.values()) {
    if (call.chatId === chatId) {
      call.lastActivityAt = Date.now();
      return call;
    }
  }
  return undefined;
}

/** Idempotent join — re-joining refreshes the stored username. */
export function joinGroupCall(
  callId: string,
  userId: string,
  username: string,
): ActiveGroupCall | undefined {
  const call = activeGroupCalls.get(callId);
  if (!call) return undefined;
  call.participants.set(userId, { userId, username, joinedAt: Date.now() });
  call.lastActivityAt = Date.now();
  return call;
}

export interface LeaveGroupCallResult {
  call: ActiveGroupCall;
  /** True when the leaving user was the last participant. */
  becameEmpty: boolean;
}

export function leaveGroupCall(callId: string, userId: string): LeaveGroupCallResult | undefined {
  const call = activeGroupCalls.get(callId);
  if (!call) return undefined;
  call.participants.delete(userId);
  call.lastActivityAt = Date.now();
  const becameEmpty = call.participants.size === 0;
  if (becameEmpty) {
    activeGroupCalls.delete(callId);
  }
  return { call, becameEmpty };
}

export function endGroupCall(callId: string): ActiveGroupCall | undefined {
  const call = activeGroupCalls.get(callId);
  if (!call) return undefined;
  activeGroupCalls.delete(callId);
  return call;
}

/** Test-only: reset the registry between unit tests. */
export function clearGroupCallsForTests(): void {
  activeGroupCalls.clear();
}

/** Serialize a call for REST responses (Maps are not JSON-friendly). */
export function serializeGroupCall(call: ActiveGroupCall) {
  return {
    callId: call.callId,
    chatId: call.chatId,
    chatName: call.chatName,
    callerId: call.callerId,
    callerName: call.callerName,
    callType: call.callType,
    startedAt: call.createdAt,
    participants: Array.from(call.participants.values()).map((p) => ({
      userId: p.userId,
      username: p.username,
    })),
  };
}
