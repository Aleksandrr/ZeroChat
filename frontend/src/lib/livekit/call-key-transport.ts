/**
 * Call-key transport — deliver the E2EE room key of a LiveKit call through
 * the REGULAR Signal-encrypted chat message channel.
 *
 * The server must never see the key: for PRIVATE chats it rides
 * multi_message (per-device Signal sessions), for GROUP chats it rides
 * group_message (sender-key group encryption). The receiving side's
 * message handlers recognize the `call_key` payload after decryption and
 * dispatch the `zerochat:call-key` window event (buffered by
 * GroupCallContext).
 *
 * Reconstructed from the caller (GroupCallContext.deliverCallKey) and the
 * canonical encryption flows in useChatMessages.sendMessage — the tracked
 * final was lost in the wave-4 platform wipe.
 */

import type { EncryptedMessage, PreKeyBundle } from '@/lib/signal/types';
import type { ApiPreKeyBundle } from '@/lib/signal/utils/bundle-converter';
import type { Chat } from '@/types';

import type { CallKeyEventPayload } from './e2ee-keys';

/** Minimal Signal facade the transport needs (satisfied by SignalContext). */
export interface CallKeySignalFacade {
  hasSession: (recipientId: string, deviceId: number) => Promise<boolean>;
  processPreKeyBundle: (recipientId: string, deviceId: number, bundle: PreKeyBundle) => Promise<void>;
  encrypt: (recipientId: string, deviceId: number, plaintext: string) => Promise<EncryptedMessage>;
  initializeSenderKey: (groupId: string) => Promise<Uint8Array>;
  encryptGroupMessage: (groupId: string, plaintext: string) => Promise<EncryptedMessage>;
  getDeviceId: () => number | null;
}

export interface SendCallKeyMessageDeps {
  getUserId: () => string | undefined;
  /** PRIVATE chats: the peer (fallback to the first participant). */
  getRecipientId: () => string | undefined;
  sendMultiDeviceMessage: (
    chatId: string,
    recipientId: string,
    recipientMessages: { deviceId: number; content: string; messageType: number }[],
    senderMessages?: { deviceId: number; content: string; messageType: number }[],
    attachments?: never[],
    replyTo?: undefined,
    metadata?: Record<string, unknown>,
  ) => Promise<string>;
  sendGroupMessage: (
    chatId: string,
    senderUserId: string,
    senderDeviceId: string,
    content: string,
    messageId?: string,
    senderKeyId?: string,
    replyTo?: undefined,
    attachments?: never[],
    senderKeyDistribution?: string,
    metadata?: Record<string, unknown>,
  ) => Promise<string>;
  signal: CallKeySignalFacade;
  arrayBufferToBase64: (buffer: Uint8Array) => string;
  getPreKeyBundle: (userId: string, deviceId: string) => Promise<ApiPreKeyBundle>;
  apiBundleToPreKeyBundle: (bundle: ApiPreKeyBundle) => PreKeyBundle;
  getRecipientDevices: (userId: string) => Promise<{ deviceId: number }[]>;
  /** Set of `${userId}.${deviceId}` with known-good sessions. */
  establishedSessions: Set<string>;
}

/**
 * Deliver the call key to every (other) member of the chat. Throws when
 * the underlying channel fails — the caller aborts the call so nobody
 * ends up in a room they cannot decrypt.
 */
export async function sendCallKeyMessage(
  chat: Chat,
  payload: CallKeyEventPayload,
  deps: SendCallKeyMessageDeps,
): Promise<void> {
  const content = JSON.stringify(payload);
  const userId = deps.getUserId();
  if (!userId) throw new Error('Not authenticated');

  // ==================== GROUP chats: sender-key encryption ====================
  if (chat.isGroup) {
    const skdm = await deps.signal.initializeSenderKey(chat.id);
    const skdmBase64 = deps.arrayBufferToBase64(skdm);
    const encrypted = await deps.signal.encryptGroupMessage(chat.id, content);
    await deps.sendGroupMessage(
      chat.id,
      userId,
      String(deps.signal.getDeviceId() ?? ''),
      deps.arrayBufferToBase64(encrypted.body),
      undefined, // messageId (server assigns)
      undefined, // senderKeyId
      undefined, // replyTo
      undefined, // attachments
      skdmBase64, // senderKeyDistribution
      { callEvent: true },
    );
    return;
  }

  // ==================== PRIVATE chats: per-device sessions ====================
  const recipientId = deps.getRecipientId();
  if (!recipientId) throw new Error('Call key recipient not found');

  const recipientDevices = await deps.getRecipientDevices(recipientId);
  if (recipientDevices.length === 0) {
    throw new Error('Recipient has no registered devices');
  }

  const currentDeviceId = deps.signal.getDeviceId();
  const senderDevices = await deps.getRecipientDevices(userId);
  const otherSenderDevices = senderDevices.filter((d) => d.deviceId !== currentDeviceId);

  // Establish missing sessions (bundle fetch + processPreKeyBundle).
  const ensureSession = async (targetUserId: string, deviceId: number): Promise<void> => {
    const sessionKey = `${targetUserId}.${deviceId}`;
    if (deps.establishedSessions.has(sessionKey)) return;
    if (await deps.signal.hasSession(targetUserId, deviceId)) {
      deps.establishedSessions.add(sessionKey);
      return;
    }
    const bundle = await deps.getPreKeyBundle(targetUserId, deviceId.toString());
    await deps.signal.processPreKeyBundle(targetUserId, deviceId, deps.apiBundleToPreKeyBundle(bundle));
    deps.establishedSessions.add(sessionKey);
  };

  for (const device of recipientDevices) {
    await ensureSession(recipientId, device.deviceId);
  }
  for (const device of otherSenderDevices) {
    await ensureSession(userId, device.deviceId);
  }

  // Encrypt for each recipient device sequentially.
  const recipientMessages: { deviceId: number; content: string; messageType: number }[] = [];
  for (const device of recipientDevices) {
    const encrypted = await deps.signal.encrypt(recipientId, device.deviceId, content);
    recipientMessages.push({
      deviceId: device.deviceId,
      content: deps.arrayBufferToBase64(encrypted.body),
      messageType: encrypted.type,
    });
  }

  // Self-delivery to the sender's other devices.
  let senderMessages: { deviceId: number; content: string; messageType: number }[] | undefined;
  if (otherSenderDevices.length > 0) {
    senderMessages = [];
    for (const device of otherSenderDevices) {
      const encrypted = await deps.signal.encrypt(userId, device.deviceId, content);
      senderMessages.push({
        deviceId: device.deviceId,
        content: deps.arrayBufferToBase64(encrypted.body),
        messageType: encrypted.type,
      });
    }
  }

  await deps.sendMultiDeviceMessage(
    chat.id,
    recipientId,
    recipientMessages,
    senderMessages,
    undefined,
    undefined,
    { callEvent: true },
  );
}
