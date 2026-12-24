/**
 * Group SenderKey operations (implementation core).
 *
 * The method bodies of SignalProtocol's group half, extracted as module
 * functions (RULES.md §1.11); the class delegates 1:1, behavior
 * unchanged.
 */

import {
  distId,
  makeAddress,
  message_type_sender_key,
  operationQueue,
  requireLocalAddress,
  requireSenderKeyStore,
  wasmModule,
} from './signal-runtime';
import * as storage from './storage';
import type {
  EncryptedMessage,
} from './types';
import * as utils from './utils';

/**
 * Initialize (mint) the local user's SenderKey chain for a group.
 *
 * DEADLOCK FIX (iter #68): the raw body lives in `initializeSenderKeyInner`
 * WITHOUT the operation-queue mutex. `initializeSenderKeyOp` (this export)
 * wraps it in `operationQueue.enqueue` for standalone callers, but any
 * caller that is ALREADY inside an enqueued operation MUST use the Inner
 * form — the queue is a non-reentrant mutex, so a nested `enqueue` waits
 * for the outer operation which itself waits for the nested one, bricking
 * the whole Signal pipeline (every later operation hangs forever).
 */
export async function initializeSenderKeyOp(userId: string, groupId: string): Promise<Uint8Array> {
  return operationQueue.enqueue(() => initializeSenderKeyInner(userId, groupId));
}

/** Queue-free core of `initializeSenderKeyOp` — call ONLY while already
 *  holding the operation queue (inside another enqueued operation). */
export async function initializeSenderKeyInner(userId: string, groupId: string): Promise<Uint8Array> {
  const senderKeyStore = requireSenderKeyStore();
  const localAddress = requireLocalAddress();

  try {
    const skdm = await wasmModule!.createSenderKeyDistribution(localAddress, await distId(groupId), senderKeyStore);

    const senderKeyState = await senderKeyStore.export_sender_key(localAddress, await distId(groupId));
    if (!senderKeyState) {
      throw new Error('Failed to export sender key state');
    }

    await storage.storeSenderKey({
      id: storage.generateSenderKeyId(groupId, userId),
      groupId,
      senderUserId: userId,
      senderKeyId: 0,
      senderKeyState: utils.uint8ArrayToBase64(senderKeyState),
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });

    return skdm;
  } catch (error) {
    console.error(`[Signal] Failed to initialize Sender Key for group ${groupId}:`, error);
    throw error;
  }
}

export async function addSenderKeyOp(
groupId: string,
senderUserId: string,
senderKeyId: number,
senderKeyState: string,
): Promise<void> {
  const senderKeyStore = requireSenderKeyStore();

  return operationQueue.enqueue(async () => {
    try {
      // senderKeyState is base64-encoded bytes (legacy shape).
      const senderKeyBytes = utils.base64ToUint8Array(senderKeyState);
      const address = makeAddress(senderUserId, senderKeyId);
      await senderKeyStore.import_sender_key(address, await distId(groupId), senderKeyBytes);

      await storage.storeSenderKey({
        id: storage.generateSenderKeyId(groupId, senderUserId),
        groupId,
        senderUserId,
        senderKeyId,
        senderKeyState,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
    } catch (error) {
      console.error(`[Signal] Failed to add Sender Key for group ${groupId}:`, error);
      throw error;
    }
  });
}

export async function encryptGroupMessageOp(userId: string, deviceId: number, groupId: string, message: string): Promise<EncryptedMessage> {
  const senderKeyStore = requireSenderKeyStore();
  const localAddress = requireLocalAddress();

  return operationQueue.enqueue(async () => {
    try {
      // Ensure we have a sender key for this group.
      // DEADLOCK FIX (iter #68): Inner form — we are already inside the
      // operation queue; the Op form would nest a second `enqueue` on the
      // non-reentrant mutex and hang the pipeline forever.
      const senderKeys = await storage.getSenderKeysByGroup(groupId);
      if (senderKeys.length === 0) {
        await initializeSenderKeyInner(userId, groupId);
      } else {
        // Check if our key is already loaded in WASM.
        let existing: Uint8Array | null = null;
        try {
          existing = await senderKeyStore.export_sender_key(localAddress, await distId(groupId)) ?? null;
        } catch {
          existing = null;
        }
        if (!existing) {
          const mySenderKey = senderKeys.find(sk => sk.senderUserId === userId);
          if (mySenderKey?.senderKeyState) {
            try {
              const senderKeyBytes = utils.base64ToUint8Array(mySenderKey.senderKeyState);
              if (senderKeyBytes.length === 0) {
                throw new Error('Sender key bytes empty');
              }
              await senderKeyStore.import_sender_key(localAddress, await distId(groupId), senderKeyBytes);
            } catch (e) {
              console.warn('[Signal] Failed to import sender key, reinitializing:', e);
              await initializeSenderKeyInner(userId, groupId);
            }
          } else {
            await initializeSenderKeyInner(userId, groupId);
          }
        }
      }

      const messageBytes = new TextEncoder().encode(message);
      const encrypted = await wasmModule!.encryptGroupMessage(localAddress, await distId(groupId), messageBytes, senderKeyStore);

      // Persist the advanced chain state.
      try {
        const senderKeyState = await senderKeyStore.export_sender_key(localAddress, await distId(groupId));
        if (senderKeyState) {
          await storage.storeSenderKey({
            id: storage.generateSenderKeyId(groupId, userId),
            groupId,
            senderUserId: userId,
            senderKeyId: 0,
            senderKeyState: utils.uint8ArrayToBase64(senderKeyState),
            createdAt: Date.now(),
            updatedAt: Date.now(),
          });
        }
      } catch {
        // persistence is best-effort
      }

      return {
        type: message_type_sender_key(),
        body: encrypted,
        senderUserId: userId,
        senderDeviceId: deviceId,
      };
    } catch (error) {
      console.error(`[Signal] Failed to encrypt group message for ${groupId}:`, error);
      throw error;
    }
  });
}

export async function decryptGroupMessageOp(
deviceId: number,
groupId: string,
senderUserId: string,
senderDeviceId: number,
message: Uint8Array,
_messageType: number,
): Promise<string> {
  const senderKeyStore = requireSenderKeyStore();

  return operationQueue.enqueue(async () => {
    try {
      const senderAddress = makeAddress(senderUserId, senderDeviceId);

      // Ensure sender's sender key is loaded in WASM.
      let existingSenderKey: Uint8Array | null = null;
      try {
        existingSenderKey = await senderKeyStore.export_sender_key(senderAddress, await distId(groupId)) ?? null;
      } catch {
        existingSenderKey = null;
      }
      if (!existingSenderKey) {
        const senderKeyRecord = await storage.getSenderKey(groupId, senderUserId);
        if (senderKeyRecord?.senderKeyState) {
          try {
            const senderKeyBytes = utils.base64ToUint8Array(senderKeyRecord.senderKeyState);
            await senderKeyStore.import_sender_key(senderAddress, await distId(groupId), senderKeyBytes);
          } catch (e) {
            console.warn('[Signal] Failed to import sender key for decryption:', e);
            throw new Error('Missing sender key for decryption', { cause: e });
          }
        } else {
          throw new Error('No sender key record found for decryption');
        }
      }

      const decryptedBytes = await wasmModule!.decryptGroupMessage(senderAddress, message, senderKeyStore);
      const decrypted = new TextDecoder().decode(decryptedBytes);

      // Persist the advanced chain state.
      try {
        const senderKeyState = await senderKeyStore.export_sender_key(senderAddress, await distId(groupId));
        if (senderKeyState) {
          await storage.storeSenderKey({
            id: storage.generateSenderKeyId(groupId, senderUserId),
            groupId,
            senderUserId,
            senderKeyId: senderDeviceId,
            senderKeyState: utils.uint8ArrayToBase64(senderKeyState),
            createdAt: Date.now(),
            updatedAt: Date.now(),
          });
        }
      } catch {
        // persistence is best-effort
      }

      return decrypted;
    } catch (error) {
      console.error(`[Signal] Failed to decrypt group message from ${senderUserId} for ${groupId}:`, error);
      throw error;
    }
  });
}
