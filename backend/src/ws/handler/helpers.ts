import { WSMessage } from '../types.js';
import { linkMediaToChat } from '../../services/media.js';

/**
 * Validates incoming WebSocket message structure
 */
export function isValidMessage(message: WSMessage): boolean {
  // Ping messages have relaxed validation (no messageId required)
  if (message && message.type === 'ping' && message.timestamp) {
    return true;
  }

  const validTypes = [
    'auth', 'prekey', 'message', 'ack', 'error', 'heartbeat', 'handshake',
    'typing', 'session_sync', 'message_retry', 'mark_read', 'multi_message',
    'ping', 'pong', 'sync_request', 'sync_history', 'sync_ack', 'device_online',
    'ready', 'sync_invite', 'sync_accept', 'sync_cancel', 'sync_reject',
    'group_message', 'group_key_update', 'group_sync', 'sender_key_distribution_message',
    'favorites_message', 'favorites_ack',
    // Command Bus types
    'command', 'command_ack', 'command_event', 'command_error',
    // Call Signaling (LiveKit era: social layer only, no SDP/ICE relay)
    'call_offer', 'call_answer', 'call_reject', 'call_end', 'call_busy',
    // Unified LiveKit group-call signaling (social layer only)
    'call_group_start', 'call_group_join', 'call_group_leave', 'call_group_decline', 'call_group_end',
  ];

  return !!(
    message &&
    typeof message.type === 'string' &&
    validTypes.includes(message.type) &&
    message.timestamp &&
    (message.id || message.messageId)
  );
}

/**
 * Extracts Bearer token from Authorization header.
 *
 * FIX: Fastify's `request.headers` is a plain object (not a `Headers`
 * instance), so calling `request.headers.get(...)` throws at runtime.
 * Access the header directly via `request.headers.authorization`.
 */
export function getAuthHeader(request: { headers: { authorization?: string | undefined } }): string | null {
  const authHeader = request.headers?.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    return authHeader.substring(7);
  }
  return null;
}

/**
 * SECURITY (audit rec. P1-2): bind streamed media objects to the chat the
 * referencing message was sent to. Called from the multi-device / group /
 * favorites message handlers after sender identity + membership checks.
 *
 * Semantics (see services/media.ts): first-wins and owner-only — a
 * participant cannot hijack access to someone else's media by mentioning
 * its id, and an object already linked to another chat stays untouched.
 * Best-effort: a failed link never blocks message delivery; the recipient
 * simply receives a 403 when trying to download the unlinked object.
 */
export async function linkMediaForChat(
  attachments: { mediaId?: string }[] | undefined | null,
  chatId: string,
  senderUserId: string
): Promise<void> {
  if (!Array.isArray(attachments) || attachments.length === 0) return;
  const mediaIds = attachments
    .map((a) => (typeof a?.mediaId === 'string' && a.mediaId.length > 0 ? a.mediaId : null))
    .filter((id): id is string => id !== null);
  if (mediaIds.length === 0) return;

  try {
    const linked = await linkMediaToChat(mediaIds, chatId, senderUserId);
    if (linked > 0) {
      console.info(`[WS] Linked ${linked} media object(s) to chat ${chatId}`);
    }
  } catch (error) {
    console.warn('[WS] Failed to link media objects to chat:', error);
  }
}
