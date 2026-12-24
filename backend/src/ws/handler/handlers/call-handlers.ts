/**
 * Call Handlers — relay-only signaling for 1:1 calls (LiveKit era).
 *
 * The server does NOT decrypt or inspect call payloads — it relays the
 * SOCIAL layer (ring/answer/reject/end/busy) between caller and callee
 * based on userId lookup in the WebSocketManager. Media rides LiveKit
 * rooms; access tokens are minted by routes/calls.ts.
 *
 * The in-memory call registry (ws/call-registry.ts) is the SINGLE source
 * of truth for "who may get a media token for call X": call_offer
 * registers the call, call_end / call_busy / call_reject remove it, and
 * the token route validates membership against the SAME map. (Before
 * this unification the handlers kept a private map the token route never
 * saw — 1:1 calls died with CALL_NOT_FOUND right after answer.)
 *
 * Signaling is sent in cleartext through the WS relay — standard
 * practice (Signal, WhatsApp, Telegram all do this); the media keys
 * never pass through here.
 */

import type { WebSocketManager } from '../../manager.js';
import type { WebSocketClient } from '../client.js';
import type {
  CallOfferPayload,
  CallAnswerPayload,
  CallEndPayload,
} from '../../types.js';
import {
  getCall,
  registerCall,
  removeCall,
  sweepStaleCalls,
} from '../../call-registry.js';
import { prisma } from '../../../prisma/client.js';

type WSMessage = { type: string; payload: unknown; timestamp: number; id: string; messageId?: string };

/**
 * Optional identity/routing fields the frontend may attach to any call
 * payload; used defensively to validate the sender is not the target.
 */
interface CallRouteHints {
  callerId?: string | undefined;
  recipientId?: string | undefined;
  fromUserId?: string | undefined;
}

/**
 * SECURITY helper: emit a SENDER_MISMATCH error to the client without
 * closing the socket. We deliberately do NOT close the socket (or
 * send a close-code) so we don't leak timing info about whether the
 * target user/call exists.
 */
function rejectSenderMismatch(sender: WebSocketClient): void {
  sender.send({
    type: 'error',
    payload: { code: 'SENDER_MISMATCH', message: 'Sender identity mismatch' },
    timestamp: Date.now(),
    id: crypto.randomUUID(),
  });
}

function relayToUser(
  manager: WebSocketManager,
  userId: string,
  message: WSMessage,
  excludeDeviceId?: string,
): number {
  const clients = manager.getClientsByUserId(userId);
  let delivered = 0;
  for (const client of clients) {
    if (excludeDeviceId && client.getDeviceId() === excludeDeviceId) continue;
    if (client.isOpen()) {
      client.send(message);
      delivered++;
    }
  }
  return delivered;
}

export async function handleCallOffer(
  payload: CallOfferPayload,
  sender: WebSocketClient,
  manager: WebSocketManager,
): Promise<void> {
  const { callId, recipientId, callerId, callerName, callType, chatId, sdp, e2ee } = payload;

  // SECURITY: The authenticated WS user must equal `callerId`.
  // Without this check, a malicious user could place calls that
  // appear to originate from someone else.
  if (callerId !== sender.getUserId()) {
    rejectSenderMismatch(sender);
    return;
  }

  // Verify that caller and recipient have a shared chat (optional security check)
  if (chatId) {
    const chat = await prisma.chat.findFirst({
      where: {
        id: chatId,
        chatUsers: { some: { userId: callerId } },
        AND: { chatUsers: { some: { userId: recipientId } } },
      },
      select: { id: true },
    });
    if (!chat) {
      sender.send({
        type: 'call_end',
        payload: { callId, reason: 'failed' },
        timestamp: Date.now(),
        id: crypto.randomUUID(),
      });
      return;
    }
  }

  sweepStaleCalls();
  // Registry (single source of truth): the token route validates
  // callers against THIS entry — without it, 1:1 calls 404 on
  // POST /api/calls/token right after call_answer.
  registerCall(callId, { callerId, recipientId, callType, createdAt: Date.now() });

  // Relay to all of the recipient's online devices (multi-device ring).
  // The e2ee flag is pass-through metadata (the key itself travels in
  // the Signal-encrypted chat channel, never on this bus).
  const delivered = relayToUser(manager, recipientId, {
    type: 'call_offer',
    payload: { callId, callerId, callerName, callType, chatId, sdp, e2ee },
    timestamp: Date.now(),
    id: crypto.randomUUID(),
  }, sender.getDeviceId());

  // If the recipient has NO online devices, fail fast instead of letting
  // the caller ring forever (there is no push notification fallback yet).
  if (delivered === 0) {
    removeCall(callId);
    sender.send({
      type: 'call_end',
      payload: { callId, reason: 'unavailable' },
      timestamp: Date.now(),
      id: crypto.randomUUID(),
    });
  }
}

export async function handleCallAnswer(
  payload: CallAnswerPayload,
  sender: WebSocketClient,
  manager: WebSocketManager,
): Promise<void> {
  const { callId, callerId, answer } = payload;

  // SECURITY: The answer is sent by the call RECIPIENT (the person
  // being called), not the caller. The authenticated WS user must
  // therefore NOT be the caller. If `recipientId` is present in the
  // payload (some clients include it), we additionally verify that
  // it matches the sender.
  if (callerId === sender.getUserId()) {
    rejectSenderMismatch(sender);
    return;
  }
  const payloadRecipientId = (payload as CallRouteHints).recipientId;
  if (payloadRecipientId && payloadRecipientId !== sender.getUserId()) {
    rejectSenderMismatch(sender);
    return;
  }
  // With the call registry we can verify strictly that the answerer is
  // the registered recipient of this call.
  const call = getCall(callId);
  if (call && sender.getUserId() !== call.recipientId) {
    rejectSenderMismatch(sender);
    return;
  }

  // Relay SDP answer to the caller
  relayToUser(manager, callerId, {
    type: 'call_answer',
    payload: { callId, answer },
    timestamp: Date.now(),
    id: crypto.randomUUID(),
  }, sender.getDeviceId());
}

export async function handleCallReject(
  payload: CallEndPayload,
  sender: WebSocketClient,
  manager: WebSocketManager,
): Promise<void> {
  const { callId } = payload;

  // SECURITY: Reject is sent by the call recipient. The caller
  // must not be the sender (same rationale as handleCallAnswer).
  const callerId = (payload as CallRouteHints).callerId;
  if (callerId && callerId === sender.getUserId()) {
    rejectSenderMismatch(sender);
    return;
  }

  // With the registry: verify the rejecter is the registered recipient
  // and route to the registered caller (no client-trusted routing).
  const call = getCall(callId);
  if (call) {
    if (sender.getUserId() !== call.recipientId) {
      rejectSenderMismatch(sender);
      return;
    }
    removeCall(callId);
    relayToUser(manager, call.callerId, {
      type: 'call_reject',
      payload: { callId, reason: 'rejected' },
      timestamp: Date.now(),
      id: crypto.randomUUID(),
    }, sender.getDeviceId());
    return;
  }

  // Fallback (call not registered — e.g. server restarted): relay to the
  // client-provided callerId, provided the sender is not the caller.
  relayToUser(manager, callerId ?? '', {
    type: 'call_reject',
    payload: { callId, reason: 'rejected' },
    timestamp: Date.now(),
    id: crypto.randomUUID(),
  }, sender.getDeviceId());
}

export async function handleCallEnd(
  payload: CallEndPayload,
  sender: WebSocketClient,
  manager: WebSocketManager,
): Promise<void> {
  const { callId } = payload;

  // SECURITY: Either the caller or the recipient may end a call.
  // With the registry we verify the sender is one of the registered
  // parties and route to the OTHER party (client routing fields are
  // only used as a fallback for calls the server no longer knows).
  const call = getCall(callId);
  if (call) {
    const senderId = sender.getUserId();
    if (senderId !== call.callerId && senderId !== call.recipientId) {
      rejectSenderMismatch(sender);
      return;
    }
    removeCall(callId);
    const otherPartyId = senderId === call.callerId ? call.recipientId : call.callerId;
    relayToUser(manager, otherPartyId, {
      type: 'call_end',
      payload: { callId, reason: payload.reason ?? 'ended' },
      timestamp: Date.now(),
      id: crypto.randomUUID(),
    }, sender.getDeviceId());
    return;
  }

  // Fallback (unregistered call): the frontend's `recipientId`/`callerId`
  // fields denote the OTHER party (relay target), never the sender.
  // Validate only that the target is not the sender itself.
  const callerId = (payload as CallRouteHints).callerId;
  const recipientId = (payload as CallRouteHints).recipientId;
  const otherPartyId = recipientId ?? callerId;
  if (!otherPartyId || otherPartyId === sender.getUserId()) {
    rejectSenderMismatch(sender);
    return;
  }
  relayToUser(manager, otherPartyId, {
    type: 'call_end',
    payload: { callId, reason: payload.reason ?? 'ended' },
    timestamp: Date.now(),
    id: crypto.randomUUID(),
  }, sender.getDeviceId());
}

export async function handleCallBusy(
  payload: CallEndPayload,
  sender: WebSocketClient,
  manager: WebSocketManager,
): Promise<void> {
  const { callId } = payload;

  // SECURITY: busy is reported by the call RECIPIENT to the caller.
  // The frontend sends { callId, callerId } where callerId is the
  // CALLER (the other party), not the sender.
  const callerId = (payload as CallRouteHints).callerId;
  const senderId = sender.getUserId();
  if (callerId && callerId === senderId) {
    rejectSenderMismatch(sender);
    return;
  }

  const call = getCall(callId);
  if (call) {
    // Registered call: sender must be the recipient; relay to the caller.
    if (senderId !== call.recipientId) {
      rejectSenderMismatch(sender);
      return;
    }
    removeCall(callId);
    relayToUser(manager, call.callerId, {
      type: 'call_busy',
      payload: { callId },
      timestamp: Date.now(),
      id: crypto.randomUUID(),
    }, sender.getDeviceId());
    return;
  }

  // Fallback (unregistered call): relay to the client-provided callerId.
  if (!callerId) {
    rejectSenderMismatch(sender);
    return;
  }
  relayToUser(manager, callerId, {
    type: 'call_busy',
    payload: { callId },
    timestamp: Date.now(),
    id: crypto.randomUUID(),
  }, sender.getDeviceId());
}
