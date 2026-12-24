/**
 * Signal Protocol crypto helpers for P2P history sync (Sesame §3.3/§4.1).
 * Extracted as free functions from the P2PSyncManager class (RULES.md
 * §1.11); the manager delegates 1:1.
 */

import {
  decryptMessage,
  encryptMessage,
  getCurrentUserId,
  hasSession,
  isSignalInitialized,
  processPreKeyBundle,
} from '@/lib/signal';
import type { PreKeyBundle } from '@/lib/signal/types';

/** Fetches a PreKeyBundle for another device of the same user. */
export type FetchPreKeyBundleFn = (userId: string, deviceId: number) => Promise<PreKeyBundle | null>;

/**
 * Ensure Signal Protocol session exists with another device.
 * Per Sesame spec, devices of the same user establish sessions via X3DH/PQXDH.
 *
 * @param targetDeviceId - Signal device ID (1-127) of the other device
 * @param fetchPreKeyBundle - config hook to fetch the target device's bundle
 */
export async function ensureSessionWithDevice(
  targetDeviceId: number,
  fetchPreKeyBundle: FetchPreKeyBundleFn | undefined
): Promise<void> {
  if (!isSignalInitialized()) {
    throw new Error('[P2PSync] Signal Protocol not initialized');
  }

  const currentUserId = getCurrentUserId();
  if (!currentUserId) {
    throw new Error('[P2PSync] Current user ID not available');
  }

  // Check if session already exists
  const sessionExists = await hasSession(currentUserId, targetDeviceId);
  if (sessionExists) {
    return;
  }

  // Fetch PreKeyBundle for the target device
  if (!fetchPreKeyBundle) {
    throw new Error('[P2PSync] fetchPreKeyBundle not configured - cannot establish session');
  }

  const bundle = await fetchPreKeyBundle(currentUserId, targetDeviceId);
  if (!bundle) {
    throw new Error(`[P2PSync] Could not fetch PreKeyBundle for device ${targetDeviceId}`);
  }

  // Process the PreKeyBundle to establish session
  await processPreKeyBundle(currentUserId, targetDeviceId, bundle);
}

/**
 * Encrypt history for a specific device using Signal Protocol.
 *
 * Per Sesame spec section 3.3, messages to other devices of the same user
 * are encrypted using Signal Protocol sessions. This provides:
 * - Forward secrecy via Double Ratchet
 * - Authentication via identity keys
 * - Post-quantum security via PQXDH
 *
 * @param data - History data to encrypt
 * @param targetSignalDeviceId - Signal device ID (1-127) of the receiving device
 * @param fetchPreKeyBundle - config hook (see ensureSessionWithDevice)
 * @returns encrypted body prefixed with 1 message-type byte
 */
export async function encryptHistoryForDevice(
  data: Uint8Array,
  targetSignalDeviceId: number | undefined,
  fetchPreKeyBundle: FetchPreKeyBundleFn | undefined
): Promise<Uint8Array> {
  if (!isSignalInitialized()) {
    throw new Error('[P2PSync] Signal Protocol not initialized');
  }

  const currentUserId = getCurrentUserId();
  if (!currentUserId) {
    throw new Error('[P2PSync] Current user ID not available');
  }

  // Validate Signal device ID
  if (targetSignalDeviceId === undefined || targetSignalDeviceId === null) {
    throw new Error('[P2PSync] Signal device ID is required for encryption');
  }

  // Ensure session exists with the target device
  await ensureSessionWithDevice(targetSignalDeviceId, fetchPreKeyBundle);

  // Encrypt using Signal Protocol
  // The recipient is the same user (userId), but different device
  const encrypted = await encryptMessage(currentUserId, targetSignalDeviceId, data);

  // Return the encrypted body with message type prefix
  // Format: [1 byte message type] + [encrypted body]
  const result = new Uint8Array(1 + encrypted.body.length);
  result[0] = encrypted.type;
  result.set(encrypted.body, 1);

  return result;
}

/**
 * Decrypt history from a device using Signal Protocol.
 *
 * @param data - Encrypted history data (format: [1 byte type] + [encrypted body])
 * @param senderSignalDeviceId - Signal device ID of the sending device
 */
export async function decryptHistoryFromDevice(
  data: Uint8Array,
  senderSignalDeviceId: number | undefined
): Promise<Uint8Array> {
  if (!isSignalInitialized()) {
    throw new Error('[P2PSync] Signal Protocol not initialized');
  }

  const currentUserId = getCurrentUserId();
  if (!currentUserId) {
    throw new Error('[P2PSync] Current user ID not available');
  }

  // Validate Signal device ID
  if (senderSignalDeviceId === undefined || senderSignalDeviceId === null) {
    throw new Error('[P2PSync] Signal device ID is required for decryption');
  }

  // Extract message type and body
  if (data.length < 2) {
    throw new Error('[P2PSync] Encrypted data too short');
  }

  const messageType = data[0];
  const encryptedBody = data.slice(1);

  // Decrypt using Signal Protocol
  const decrypted = await decryptMessage(
    currentUserId,
    senderSignalDeviceId,
    encryptedBody,
    messageType
  );

  return decrypted.body;
}
