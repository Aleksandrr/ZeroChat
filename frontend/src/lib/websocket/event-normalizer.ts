/**
 * Canonical server→client event normalization.
 *
 * The backend emits WS events with snake_case / lowercase types
 * ('message', 'delivery', 'session_sync', 'message_retry', 'presence', ...),
 * while frontend consumers subscribe to a mix of canonical names — some expect
 * the FULL envelope ({type, payload, ...}), others the UNWRAPPED payload.
 *
 * Additionally, the SharedWorker routes events to tabs by comparing the
 * SUBSCRIBED event name with the SERVER message type — so a tab subscribed to
 * 'SESSION_SYNC' would never receive the server's 'session_sync' event.
 *
 * This module is the single source of truth for that mapping. Both transport
 * modes (direct WebSocketConnection and WorkerWebSocketClient) MUST
 * (a) translate canonical subscription names to server types when asking the
 *     SharedWorker for routing (serverTypeForCanonical), and
 * (b) dispatch incoming server messages through dispatchServerEvent() so that
 *     subscribers observe identical event names AND shapes in both modes.
 *
 * Shape contract for subscribers:
 *   FULL ENVELOPE (subscribers read msg.payload themselves):
 *     'message'            — new E2EE message (also fanned out as 'NEW_MESSAGE' payload)
 *     'call_*'             — WebRTC signaling (CallContext reads msg.payload)
 *     'SESSION_SYNC'       — session re-establishment request (onSessionSync unwraps)
 *     'MESSAGE_RETRY'      — retry request (onMessageRetry unwraps)
 *   PAYLOAD:
 *     'MESSAGE_DELIVERED'  — delivery status updates (from server 'delivery', status != 'read')
 *     'MESSAGE_READ'       — read status updates (from server 'delivery', status == 'read')
 *     'presence'           — {userId, status, lastSeen?}
 *     'USER_ONLINE' / 'USER_OFFLINE' — envelope-wrapped {payload: {userId}} (onUserOnline unwraps)
 *     everything else (command_ack/command_event/command_error, typing, read,
 *     read_ack, group_*, sync_*, favorites_message, ...) — raw payload under
 *     the server type name.
 *
 * Transport-level control messages ('pong', 'handshake_ack', top-level 'ack',
 * 'error') are NOT handled here — each transport layer processes them itself.
 */

export interface ServerMessage {
  type: string;
  payload?: unknown;
  [key: string]: unknown;
}

/**
 * Canonical subscription name → server WS message type.
 * Used to subscribe in the SharedWorker so that worker-level routing
 * (which compares against the SERVER type) actually matches.
 */
const SERVER_TYPE_BY_CANONICAL: Record<string, string> = {
  SESSION_SYNC: 'session_sync',
  MESSAGE_RETRY: 'message_retry',
  MESSAGE_DELIVERED: 'delivery',
  MESSAGE_READ: 'delivery',
  NEW_MESSAGE: 'message',
  USER_ONLINE: 'presence',
  USER_OFFLINE: 'presence',
};

/**
 * Translate a (possibly canonical) subscription name into the server WS type
 * the SharedWorker must subscribe to for it to be routed to this tab.
 * Unknown names pass through unchanged.
 */
export function serverTypeForCanonical(event: string): string {
  return SERVER_TYPE_BY_CANONICAL[event] ?? event;
}

/** Reverse map: server WS type → list of canonical names it feeds. */
const CANONICALS_BY_SERVER_TYPE: Record<string, string[]> = Object.entries(
  SERVER_TYPE_BY_CANONICAL,
).reduce<Record<string, string[]>>((acc, [canonical, serverType]) => {
  (acc[serverType] ||= []).push(canonical);
  return acc;
}, {});

export function canonicalsForServerType(serverType: string): string[] {
  return CANONICALS_BY_SERVER_TYPE[serverType] ?? [];
}

/**
 * Dispatch a server message as one or more canonical (eventName, data) pairs
 * through the provided emit callback. Guarantees identical naming and payload
 * shapes across direct and SharedWorker transport modes.
 */
export function dispatchServerEvent(
  serverMessage: ServerMessage | null | undefined,
  emit: (eventName: string, data: unknown) => void,
): void {
  const type = serverMessage?.type;
  if (!type) return;

  // ---- Envelope-shaped events -------------------------------------------------

  if (type === 'message') {
    // New E2EE message: consumers of onMessage filter msg.type === 'message'.
    emit('message', serverMessage);
    // Canonical NEW_MESSAGE fan-out (payload shape).
    emit('NEW_MESSAGE', serverMessage.payload);
    return;
  }

  if (type === 'session_sync') {
    emit('SESSION_SYNC', serverMessage);
    return;
  }

  if (type === 'message_retry') {
    emit('MESSAGE_RETRY', serverMessage);
    return;
  }

  if (type.startsWith('call_')) {
    // WebRTC signaling: CallContext subscribers read msg.payload.callId etc.
    emit(type, serverMessage);
    return;
  }

  // ---- Payload-shaped events --------------------------------------------------

  if (type === 'delivery') {
    // Delivery status: 'sent' | 'delivered' | 'read' | 'failed'.
    // Read status maps to the MESSAGE_READ canonical event; everything else to
    // MESSAGE_DELIVERED.
    const status = (serverMessage.payload as { status?: string } | undefined)?.status;
    emit(status === 'read' ? 'MESSAGE_READ' : 'MESSAGE_DELIVERED', serverMessage.payload);
    return;
  }

  if (type === 'presence') {
    const payload = serverMessage.payload as
      | { userId?: string; status?: string; lastSeen?: string }
      | undefined;
    emit('presence', payload);
    if (payload?.userId) {
      const canonical = payload.status === 'offline' ? 'USER_OFFLINE' : 'USER_ONLINE';
      // Envelope-wrapped so that the onUserOnline/onUserOffline wrappers
      // (which unwrap data.payload) keep working.
      emit(canonical, { type: canonical, payload: { userId: payload.userId } });
    }
    return;
  }

  // Default: raw payload under the server type name (command_event, typing,
  // read, read_ack, group_*, sync_*, favorites_message, device_online, ...).
  emit(type, serverMessage.payload);
}
