/**
 * Unified Call Handlers — LiveKit SFU invite/lifecycle relay.
 *
 * The server does NOT touch call media at all: audio/video flows
 * browser → LiveKit SFU → browsers, and with E2EE enabled the SFU only
 * ever sees SFrame-encrypted frames (insertable streams). These handlers
 * only relay the social layer over the existing WebSocket so that members'
 * clients can ring, show "X joined the call", and clear their UI when the
 * call ends:
 *
 *   call_group_start   (initiator → all other chat members: ring)
 *   call_group_join    (member → all chat members: joined the room)
 *   call_group_leave   (member → all chat members: left the room)
 *   call_group_decline (member → initiator only: declined the ring)
 *   call_group_end     (initiator → all chat members: over for everyone)
 *
 * UNIFIED ENGINE: both GROUP and PRIVATE (1:1) chats use these handlers —
 * in a private chat "all other members" is exactly the peer, which gives
 * 1:1 calls the same ring/join/leave lifecycle with LiveKit media.
 *
 * SECURITY model:
 *   - The authenticated WS user must match the claimed identity fields
 *     (SENDER_MISMATCH otherwise, socket stays open — no timing leaks).
 *   - Every call message requires the sender to be a MEMBER of the
 *     call's chat (verified in DB via the in-memory registry's chatId).
 *   - Only the registered initiator may call_group_end.
 *   - Routing targets come from the registry / DB, never from client
 *     fields (client fields are only a fallback for unregistered calls).
 *   - Media access itself is enforced by LiveKit room tokens minted over
 *     REST (POST /api/calls/livekit/token) — not by this relay. The E2EE
 *     room key never transits the server: it rides the Signal-encrypted
 *     chat message content (see frontend lib/livekit/e2ee-keys.ts).
 */

import type { WebSocketManager } from '../../manager.js';
import type { WebSocketClient } from '../client.js';
import type {
  CallGroupStartPayload,
  CallGroupJoinPayload,
  CallGroupLeavePayload,
  CallGroupDeclinePayload,
  CallGroupEndPayload,
} from '../../types.js';
import { prisma } from '../../../prisma/client.js';
import {
  endGroupCall,
  getActiveGroupCallByChat,
  getGroupCall,
  joinGroupCall,
  leaveGroupCall,
  registerGroupCall,
  sweepStaleGroupCalls,
} from '../../call-group-registry.js';

type WSMessage = { type: string; payload: Record<string, unknown>; timestamp: number; id: string; messageId?: string };

/** SECURITY: report a rejected message without closing the socket. */
function rejectSenderMismatch(sender: WebSocketClient, code = 'SENDER_MISMATCH'): void {
  sender.send({
    type: 'error',
    payload: { code, message: 'Sender identity mismatch' },
    timestamp: Date.now(),
    id: crypto.randomUUID(),
  });
}

/**
 * Relay a message to every currently-online member of the chat.
 * Returns the number of devices the message was delivered to.
 *
 * excludeUserId   — skip ALL devices of this user (e.g. the initiator's
 *                   own devices must not ring on call_group_start)
 * excludeDeviceId — skip just this one device (the sending device on
 *                   join/leave/end echoes, so the sender's OTHER devices
 *                   still learn about the event)
 */
async function relayToChatMembers(
  manager: WebSocketManager,
  chatId: string,
  message: WSMessage,
  opts: { excludeUserId?: string; excludeDeviceId?: string } = {},
): Promise<number> {
  // GV2: PENDING members are not call targets.
  const members = await prisma.chatUser.findMany({
    where: { chatId, status: 'ACTIVE' },
    select: { userId: true },
  });

  let delivered = 0;
  for (const member of members) {
    if (opts.excludeUserId && member.userId === opts.excludeUserId) continue;
    for (const client of manager.getClientsByUserId(member.userId)) {
      if (opts.excludeDeviceId && client.getDeviceId() === opts.excludeDeviceId) continue;
      if (client.isOpen()) {
        client.send(message);
        delivered++;
      }
    }
  }
  return delivered;
}

/** Verify the user is a member of the chat and return the membership row. */
async function getChatMembership(chatId: string, userId: string) {
  return prisma.chatUser.findFirst({
    where: { chatId, userId },
    select: { chat: { select: { id: true, name: true, type: true } } },
  });
}

/** Look up a username for server-side payload enrichment. */
async function getUsername(userId: string): Promise<string | null> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { username: true },
  });
  return user?.username ?? null;
}

// ==================== Handlers ====================

/**
 * Initiator starts a call: registers it and rings all other
 * members on all their online devices. Works for GROUP and PRIVATE
 * (1:1) chats alike — in a private chat the ring goes to the peer.
 */
export async function handleCallGroupStart(
  payload: CallGroupStartPayload,
  sender: WebSocketClient,
  manager: WebSocketManager,
): Promise<void> {
  const { callId, chatId, callerId, callerName, callType } = payload;

  // SECURITY: the authenticated user must be the claimed caller.
  if (!callId || !chatId || callerId !== sender.getUserId()) {
    rejectSenderMismatch(sender);
    return;
  }

  // Verify the chat exists and the caller is a member.
  const membership = await getChatMembership(chatId, callerId);
  if (!membership) {
    rejectSenderMismatch(sender, 'FORBIDDEN');
    return;
  }
  // Unified engine: GROUP and PRIVATE (1:1) chats both support calls.
  // FAVORITES (self-chat) and CHANNEL make no sense to ring.
  if (membership.chat.type !== 'GROUP' && membership.chat.type !== 'PRIVATE') {
    sender.send({
      type: 'error',
      payload: {
        code: 'UNSUPPORTED_CHAT_TYPE',
        message: 'Calls are available in private and group chats only',
      },
      timestamp: Date.now(),
      id: crypto.randomUUID(),
    });
    return;
  }

  sweepStaleGroupCalls();

  // One group call per chat: if one is already active, tell the initiator
  // instead of starting a second overlapping call.
  const existing = getActiveGroupCallByChat(chatId);
  if (existing && existing.callId !== callId) {
    sender.send({
      type: 'error',
      payload: {
        code: 'GROUP_CALL_ACTIVE',
        message: 'A group call is already active in this chat',
        details: { callId: existing.callId },
      },
      timestamp: Date.now(),
      id: crypto.randomUUID(),
    });
    return;
  }

  const call = registerGroupCall({
    callId,
    chatId,
    chatName: membership.chat.name,
    callerId,
    callerName: callerName || (await getUsername(callerId)) || callerId,
    callType,
  });

  console.info(
    `[GroupCall] started: callId=${callId} chat=${chatId} caller=${callerId} type=${callType}`,
  );

  // Ring all OTHER members (the initiator's own devices must not ring).
  await relayToChatMembers(
    manager,
    chatId,
    {
      type: 'call_group_start',
      payload: {
        callId,
        chatId,
        chatName: call.chatName,
        callerId,
        callerName: call.callerName,
        callType,
        participants: [
          { userId: call.callerId, username: call.callerName },
        ],
      },
      timestamp: Date.now(),
      id: crypto.randomUUID(),
    },
    { excludeUserId: callerId },
  );
}

/** A member joined the LiveKit room — announce to everyone in the chat. */
export async function handleCallGroupJoin(
  payload: CallGroupJoinPayload,
  sender: WebSocketClient,
  manager: WebSocketManager,
): Promise<void> {
  const { callId } = payload;
  const senderId = sender.getUserId();
  if (!callId) return;

  const call = getGroupCall(callId);
  if (!call) {
    // Registry miss (server restart or unknown call): the LiveKit room is
    // the real source of truth, so this is not an error — silently ignore.
    return;
  }

  // SECURITY: only chat members may announce joins for this call.
  const membership = await getChatMembership(call.chatId, senderId);
  if (!membership) {
    rejectSenderMismatch(sender, 'FORBIDDEN');
    return;
  }

  const username = (await getUsername(senderId)) ?? senderId;
  joinGroupCall(callId, senderId, username);

  console.info(`[GroupCall] join: callId=${callId} user=${senderId} (${username})`);

  await relayToChatMembers(
    manager,
    call.chatId,
    {
      type: 'call_group_join',
      payload: { callId, chatId: call.chatId, userId: senderId, username },
      timestamp: Date.now(),
      id: crypto.randomUUID(),
    },
    // The sender's OTHER devices should stop ringing, so include the
    // sender's user — only exclude the sending device itself.
    { excludeDeviceId: sender.getDeviceId() },
  );
}

/** A member left the room — announce; auto-end when the last one left. */
export async function handleCallGroupLeave(
  payload: CallGroupLeavePayload,
  sender: WebSocketClient,
  manager: WebSocketManager,
): Promise<void> {
  const { callId } = payload;
  const senderId = sender.getUserId();
  if (!callId) return;

  const call = getGroupCall(callId);
  if (!call) return; // unregistered call (restart) — nothing to relay

  // SECURITY: only chat members may announce leaves for this call.
  const membership = await getChatMembership(call.chatId, senderId);
  if (!membership) {
    rejectSenderMismatch(sender, 'FORBIDDEN');
    return;
  }

  const username = call.participants.get(senderId)?.username
    ?? (await getUsername(senderId))
    ?? senderId;

  const result = leaveGroupCall(callId, senderId);
  console.info(`[GroupCall] leave: callId=${callId} user=${senderId} (${username})`);

  await relayToChatMembers(
    manager,
    call.chatId,
    {
      type: 'call_group_leave',
      payload: { callId, chatId: call.chatId, userId: senderId, username },
      timestamp: Date.now(),
      id: crypto.randomUUID(),
    },
    { excludeDeviceId: sender.getDeviceId() },
  );

  // Last participant left → the call is over for everyone (banners, ringers
  // and "active call" hints across all members must clear).
  if (result?.becameEmpty) {
    console.info(`[GroupCall] auto-ended (empty): callId=${callId}`);
    await relayToChatMembers(
      manager,
      call.chatId,
      {
        type: 'call_group_end',
        payload: { callId, chatId: call.chatId, reason: 'empty' },
        timestamp: Date.now(),
        id: crypto.randomUUID(),
      },
      { excludeDeviceId: sender.getDeviceId() },
    );
  }
}

/** A member declined the ring — notify the initiator only. */
export async function handleCallGroupDecline(
  payload: CallGroupDeclinePayload,
  sender: WebSocketClient,
  manager: WebSocketManager,
): Promise<void> {
  const { callId } = payload;
  const senderId = sender.getUserId();
  if (!callId) return;

  const call = getGroupCall(callId);
  if (!call) return;

  // SECURITY: only chat members may decline.
  const membership = await getChatMembership(call.chatId, senderId);
  if (!membership) {
    rejectSenderMismatch(sender, 'FORBIDDEN');
    return;
  }

  const username = (await getUsername(senderId)) ?? senderId;
  console.info(`[GroupCall] decline: callId=${callId} user=${senderId} (${username})`);

  // Route to the INITIATOR (from the registry — never client fields).
  for (const client of manager.getClientsByUserId(call.callerId)) {
    if (client.getDeviceId() === sender.getDeviceId()) continue;
    if (client.isOpen()) {
      client.send({
        type: 'call_group_decline',
        payload: { callId, chatId: call.chatId, userId: senderId, username },
        timestamp: Date.now(),
        id: crypto.randomUUID(),
      });
    }
  }
}

/** The initiator ends the call for everyone. */
export async function handleCallGroupEnd(
  payload: CallGroupEndPayload,
  sender: WebSocketClient,
  manager: WebSocketManager,
): Promise<void> {
  const { callId } = payload;
  const senderId = sender.getUserId();
  if (!callId) return;

  const call = getGroupCall(callId);
  if (!call) return; // already over / unknown — nothing to relay

  // SECURITY: only the registered initiator may end the call for everyone.
  if (senderId !== call.callerId) {
    rejectSenderMismatch(sender);
    return;
  }

  endGroupCall(callId);
  console.info(`[GroupCall] ended: callId=${callId} by initiator`);

  await relayToChatMembers(
    manager,
    call.chatId,
    {
      type: 'call_group_end',
      payload: { callId, chatId: call.chatId, reason: 'ended' },
      timestamp: Date.now(),
      id: crypto.randomUUID(),
    },
    { excludeDeviceId: sender.getDeviceId() },
  );
}
