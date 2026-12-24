/**
 * Command Bus crypto helpers — payload encryption/decryption and the
 * recipient-device resolution cache. Extracted as free functions from the
 * CommandBus class (RULES.md §1.11); the class delegates 1:1.
 */

import type { EncryptedPayload } from '@/types';

import type { CommandDecryptFn, CommandEncryptFn, CommandRecipientDeviceIdsFn } from './command-bus-types';

/**
 * Encrypt a command payload for the RECIPIENT's device (P2P) or for the
 * user's OWN other device (multi-device self-delivery).
 *
 * CRITICAL FIX (preserved from the monolith): the P2P branch must resolve
 * the RECIPIENT's device ids — passing our own signalDeviceId produced
 * sessions for the impossible (recipientUserId, ownDeviceId) pair and
 * every encrypted command failed with "No session established …".
 */
export async function encryptCommandPayloadFor(
  payload: Record<string, unknown>,
  recipientId: string,
  options: {
    targetSignalDeviceId?: number;
    currentUserId: string;
    encryptFn: CommandEncryptFn;
    resolveDeviceIds: (recipientId: string) => Promise<number[]>;
  }
): Promise<EncryptedPayload> {
  const payloadStr = JSON.stringify(payload);

  let encrypted;
  if (options.targetSignalDeviceId) {
    // Multi-device: encrypt for own other device
    encrypted = await options.encryptFn(
      options.currentUserId, // recipient = self
      options.targetSignalDeviceId,
      payloadStr
    );
  } else {
    // P2P: encrypt for the RECIPIENT's device.
    const recipientDeviceIds = await options.resolveDeviceIds(recipientId);
    const recipientDeviceId = recipientDeviceIds[0];
    if (recipientDeviceId === undefined) {
      throw new Error(
        `Cannot encrypt command for ${recipientId}: recipient has no active devices with published keys`,
      );
    }
    encrypted = await options.encryptFn(
      recipientId,
      recipientDeviceId,
      payloadStr
    );
  }

  return {
    encryptedBase64: encrypted.body,
    encryptionType: 'signal_pqxdh',
  };
}

/**
 * Decrypt an encrypted command payload.
 *
 * The encrypted body's type depends on the sender's session state at
 * ENCRYPTION time: the FIRST command after a fresh PQXDH handshake is
 * a PreKeySignalMessage (type 3); subsequent ones are plain
 * SignalMessages (type 2). The envelope does not carry the type, so
 * try both — wrong-type decryption fails cleanly in the WASM layer.
 */
export async function decryptCommandPayloadBody(
  encryptedBase64: string,
  senderId: string,
  senderSignalDeviceId: number,
  decryptFn: CommandDecryptFn
): Promise<Record<string, unknown>> {
  const ciphertext = base64ToUint8Array(encryptedBase64);
  const messageTypes = [2, 3]; // SignalMessage, PreKeySignalMessage
  let lastError: unknown;
  for (const messageType of messageTypes) {
    try {
      const decrypted = await decryptFn(
        senderId,
        senderSignalDeviceId,
        ciphertext,
        messageType
      );
      return JSON.parse(decrypted);
    } catch (error) {
      lastError = error;
    }
  }
  {
    console.error('[CommandBus] Decryption failed:', lastError);
    throw new Error(`Failed to decrypt command payload: ${lastError}`);
  }
}

/**
 * TTL entry for the recipient device-id cache.
 */
export interface RecipientDevicesCacheEntry {
  ids: number[];
  expiresAt: number;
}

/**
 * Resolve the recipient's active signal device ids with a short-lived
 * cache (commands are bursty; avoids one GET /keys/devices per command).
 */
export async function resolveRecipientDeviceIdsCached(
  cache: Map<string, RecipientDevicesCacheEntry>,
  recipientId: string,
  fetcher: CommandRecipientDeviceIdsFn
): Promise<number[]> {
  const TTL_MS = 30_000;
  const cached = cache.get(recipientId);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.ids;
  }
  const ids = await fetcher(recipientId);
  cache.set(recipientId, { ids, expiresAt: Date.now() + TTL_MS });
  return ids;
}

/**
 * Base64 → Uint8Array (atob keeps binary data out of TextDecoder paths).
 */
export function base64ToUint8Array(base64: string): Uint8Array {
  const binaryString = atob(base64);
  const bytes = new Uint8Array(binaryString.length);
  for (let i = 0; i < binaryString.length; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  return bytes;
}
