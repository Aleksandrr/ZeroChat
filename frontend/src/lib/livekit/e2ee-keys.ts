/**
 * E2EE room keys for unified LiveKit calls.
 *
 * ARCHITECTURE (insertable streams / SFrame):
 *   1. The initiator generates a random 32-byte room key
 *      (generateCallKey).
 *   2. The key travels to the chat through the REGULAR Signal-encrypted
 *      message channel (multi_message for private chats, group_message
 *      for groups) — see call-key-transport.ts. The server only ever
 *      sees ciphertext.
 *   3. On accept, the callee resolves the key from (in order): the
 *      in-memory buffer, the live `zerochat:call-key` window event, or
 *      the stored decrypted chat history — then arms livekit-client's
 *      ExternalE2EEKeyProvider with it BEFORE publishing/subscribing
 *      any track.
 *
 * Reconstructed from the consumers (GroupCallContext) and the wire shape
 * the message handlers dispatch — the tracked final was lost in the
 * wave-4 platform wipe.
 */

/** Window event dispatched by the message handlers after decryption. */
export const CALL_KEY_EVENT = 'zerochat:call-key';

/** Wire shape of the encrypted call-key message content. */
export interface CallKeyEventPayload {
  kind: 'call_key';
  callId: string;
  chatId: string;
  /** Room key, base64 (32 bytes). */
  key: string;
  /** Key ratchet index (0 for the initial key). */
  keyIndex: number;
  callType: 'audio' | 'video';
  callerId: string;
  /** ms epoch. */
  createdAt: number;
}

/** Room key length in bytes (AES-256). */
const CALL_KEY_BYTES = 32;

/** Generate a fresh random room key. */
export function generateCallKey(): ArrayBuffer {
  const key = new Uint8Array(CALL_KEY_BYTES);
  crypto.getRandomValues(key);
  return key.buffer;
}

/** Encode a room key as base64 for the JSON wire. */
export function encodeCallKey(key: ArrayBuffer): string {
  const bytes = new Uint8Array(key);
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

/** Decode a base64 room key back to raw bytes. Returns null on garbage. */
export function decodeCallKey(base64: string): ArrayBuffer | null {
  try {
    const binary = atob(base64);
    if (binary.length !== CALL_KEY_BYTES) return null;
    const bytes = new Uint8Array(CALL_KEY_BYTES);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    // (indexed write loop — not simple iteration)
    return bytes.buffer;
  } catch {
    return null;
  }
}

/** Minimal message shape the history scan looks at. */
export interface CallKeyMessageLike {
  content: string | null | undefined;
  type?: string | undefined;
  senderId?: string | undefined;
  timestamp?: number | undefined;
  metadata?: { callEvent?: unknown } | undefined;
}

/**
 * Parse a decrypted message content as a call-key payload (null when the
 * message is not a call key or malformed).
 *
 * PUBLIC (iter58): the incoming-message handlers (private + group) call
 * this after Signal decryption to dispatch the `zerochat:call-key`
 * window event; the UI layer uses isCallKeyEventMessage() to hide the
 * transport artifact from the chat history.
 */
export function parseCallKeyEvent(message: CallKeyMessageLike): CallKeyEventPayload | null {
  const raw = message.content;
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (parsed['kind'] !== 'call_key') return null;
    const payload = parsed as unknown as CallKeyEventPayload;
    if (
      typeof payload.callId !== 'string' ||
      typeof payload.key !== 'string' ||
      typeof payload.chatId !== 'string'
    ) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

/**
 * True when a (decrypted) message is a call-key transport artifact —
 * machine-to-machine payload, never a user-visible bubble. Stored history
 * keeps it (the late-join key scan reads it); renderers must skip it.
 */
export function isCallKeyEventMessage(
  message: CallKeyMessageLike,
): boolean {
  return parseCallKeyEvent(message) !== null;
}

/**
 * Scan (newest-first) decrypted history for the key of a specific call —
 * the late-join path after a page reload.
 */
export function findCallKeyEvent(
  messages: CallKeyMessageLike[],
  callId: string,
): CallKeyEventPayload | null {
  for (const message of messages) {
    const event = parseCallKeyEvent(message);
    if (event && event.callId === callId) return event;
  }
  return null;
}

/**
 * Wait briefly (bounded) for the live `zerochat:call-key` event of a call —
 * the ring usually beats the key message by a few hundred milliseconds.
 * Checks the provided buffer first. Resolves null on timeout.
 */
export function waitForCallKey(
  callId: string,
  buffer: Map<string, CallKeyEventPayload>,
  timeoutMs = 3000,
): Promise<CallKeyEventPayload | null> {
  const buffered = buffer.get(callId);
  if (buffered) return Promise.resolve(buffered);

  return new Promise((resolve) => {
    const finish = (payload: CallKeyEventPayload | null): void => {
      window.removeEventListener(CALL_KEY_EVENT, onKey);
      clearTimeout(timer);
      resolve(payload);
    };
    const onKey = (e: Event): void => {
      const detail = (e as CustomEvent<CallKeyEventPayload>).detail;
      if (detail?.callId === callId) {
        buffer.set(callId, detail);
        finish(detail);
      }
    };
    const timer = setTimeout(() => {
      // Last look at the buffer before giving up (a racing set may have
      // happened without the event reaching this listener).
      finish(buffer.get(callId) ?? null);
    }, timeoutMs);

    window.addEventListener(CALL_KEY_EVENT, onKey);
  });
}
