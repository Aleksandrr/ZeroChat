/**
 * Group encryption standalone API (thin wrappers over SignalProtocol).
 * Extracted from index.ts (RULES.md §1.11).
 */

import { ensureWasmState } from './signal-keys';
import { SignalProtocol } from './signal-protocol';
import {
  currentDeviceId,
  currentUserId,
  distId,
  loadSignalModule,
  localAddress,
  localUuid,
  makeAddress,
  message_type_sender_key,
  operationQueue,
  senderKeyStore,
  setSenderKeyStore,
  wasmModule,
} from './signal-runtime';
import * as storage from './storage';
import type {
  EncryptedMessage,
} from './types';
import * as utils from './utils';

// ==================== Group Encryption Standalone Functions ====================

export async function initializeSenderKey(groupId: string): Promise<Uint8Array> {
  const proto = new SignalProtocol();
  // Reuse module-level state.
  proto.syncState(currentUserId, currentDeviceId, localUuid);
  return proto.initializeSenderKey(groupId);
}

/**
 * SECURITY (P0-5): Archive (wipe) the local user's SenderKey for a group.
 *
 * Called when group membership changes (member added/removed). Without
 * this rotation, a removed participant can keep decrypting future group
 * messages because their copy of the SenderKey never expires.
 *
 * signal-wasm 0.2.x does NOT expose a per-key `remove_sender_key` API
 * on `WasmInMemSenderKeyStore` (only `export_sender_key`/`import_sender_key`),
 * so to truly evict the old chain from WASM memory we:
 *   1. Delete the persisted record from IndexedDB.
 *   2. Free the entire in-memory `senderKeyStore` and allocate a fresh one.
 *   3. Re-import every OTHER group's sender key from IndexedDB so that
 *      unrelated groups keep working.
 *
 * The caller is expected to follow up with `initializeSenderKey(chatId)`
 * to mint a brand-new chain key + signing keypair, then broadcast the
 * new SKDM to the remaining participants.
 *
 * @param groupId  The group whose local SenderKey should be archived.
 */
export async function archiveSenderKey(groupId: string): Promise<void> {
  return operationQueue.enqueue(() => archiveSenderKeyInner(groupId));
}

/**
 * Inner implementation of `archiveSenderKey` — MUST be called from inside
 * the operation queue (either via `archiveSenderKey` or `rotateSenderKey`).
 * It does not enqueue on its own to avoid deadlocks when composed with
 * other queued operations.
 */
async function archiveSenderKeyInner(groupId: string): Promise<void> {
  if (!senderKeyStore) {
    throw new Error('SignalClient not initialized');
  }
  if (!currentUserId) {
    throw new Error('Current user ID not available');
  }

  // 1. Drop the persisted record for this (group, user).
  try {
    await storage.deleteSenderKey(groupId, currentUserId);
  } catch (e) {
    console.warn(`[Signal] archiveSenderKey: failed to delete persisted sender key for ${groupId}:`, e);
  }

  // 2. Free the in-memory store and re-create it.
  try {
    if (typeof senderKeyStore.free === 'function') {
      senderKeyStore.free();
    }
  } catch {
    // ignore — best-effort
  }
  const W = wasmModule ?? (await loadSignalModule());
  setSenderKeyStore(new W.WasmInMemSenderKeyStore());

  // 3. Re-import all OTHER sender keys (excluding the archived group/user).
  try {
    const all = await storage.getAllSenderKeys();
    for (const sk of all) {
      if (sk.groupId === groupId && sk.senderUserId === currentUserId) {
        continue; // skip the archived one
      }
      try {
        const bytes = utils.base64ToUint8Array(sk.senderKeyState);
        if (bytes.length === 0) continue;
        const address = makeAddress(sk.senderUserId, sk.senderKeyId);
        await senderKeyStore.import_sender_key(address, await distId(sk.groupId), bytes);
      } catch (e) {
        console.warn(
          `[Signal] archiveSenderKey: failed to re-import sender key for ${sk.groupId}/${sk.senderUserId}:`,
          e,
        );
      }
    }
  } catch (e) {
    console.warn('[Signal] archiveSenderKey: failed to re-import other sender keys:', e);
  }
}

/**
 * SECURITY (P0-5): Atomically archive the old SenderKey for a group and
 * initialize a fresh one. Returns the new SKDM bytes that the caller must
 * broadcast to the remaining group participants.
 *
 * Equivalent to calling `archiveSenderKey(chatId)` followed by
 * `initializeSenderKey(chatId)`, but performed inside a single operation
 * queue slot so no other operation can race with the rotation (and
 * without dead-locking on nested enqueue calls).
 */
export async function rotateSenderKey(groupId: string): Promise<Uint8Array> {
  return operationQueue.enqueue(async () => {
    await archiveSenderKeyInner(groupId);
    // Re-create the proto shim and call its initializeSenderKey directly.
    // SignalProtocol.initializeSenderKey enqueues on its own, which would
    // deadlock — so we inline the WASM call here instead.
    if (!senderKeyStore || !localAddress) {
      throw new Error('Signal client not initialized');
    }
    const skdm = await wasmModule!.createSenderKeyDistribution(localAddress, await distId(groupId), senderKeyStore);

    const senderKeyState = await senderKeyStore.export_sender_key(localAddress, await distId(groupId));
    if (!senderKeyState) {
      throw new Error('Failed to export sender key state');
    }

    await storage.storeSenderKey({
      id: storage.generateSenderKeyId(groupId, currentUserId),
      groupId,
      senderUserId: currentUserId,
      senderKeyId: 0,
      senderKeyState: utils.uint8ArrayToBase64(senderKeyState),
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });

    return skdm;
  });
}

export async function addSenderKey(
  groupId: string,
  senderUserId: string,
  senderKeyId: number,
  senderKeyState: Uint8Array | string,
): Promise<void> {
  return operationQueue.enqueue(async () => {
    if (!senderKeyStore) {
      throw new Error('SignalClient not initialized');
    }
    const wasmReady = await ensureWasmState();
    if (!wasmReady) {
      throw new Error('Signal WASM state not ready - reinitialization required');
    }

    try {
      const bytes =
        typeof senderKeyState === 'string'
          ? utils.base64ToUint8Array(senderKeyState)
          : senderKeyState;
      const address = makeAddress(senderUserId, senderKeyId);
      await senderKeyStore.import_sender_key(address, await distId(groupId), bytes);

      await storage.storeSenderKey({
        id: storage.generateSenderKeyId(groupId, senderUserId),
        groupId,
        senderUserId,
        senderKeyId,
        senderKeyState: typeof senderKeyState === 'string' ? senderKeyState : utils.uint8ArrayToBase64(senderKeyState),
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
    } catch (error) {
      console.error(`[Signal] Failed to add Sender Key for group ${groupId}:`, error);
      throw error;
    }
  });
}

export async function encryptGroupMessage(groupId: string, message: string): Promise<EncryptedMessage> {
  return operationQueue.enqueue(async () => {
    if (!senderKeyStore || !localAddress) {
      throw new Error('SignalClient not initialized');
    }
    const wasmReady = await ensureWasmState();
    if (!wasmReady) {
      throw new Error('Signal WASM state not ready - reinitialization required');
    }

    try {
      const senderKeys = await storage.getSenderKeysByGroup(groupId);
      if (senderKeys.length === 0) {
        await initializeSenderKey(groupId);
      } else {
        let existing: Uint8Array | null = null;
        try {
          existing = await senderKeyStore.export_sender_key(localAddress, await distId(groupId)) ?? null;
        } catch {
          existing = null;
        }
        if (!existing) {
          const mySenderKey = senderKeys.find(sk => sk.senderUserId === currentUserId);
          if (mySenderKey?.senderKeyState) {
            try {
              const senderKeyBytes = utils.base64ToUint8Array(mySenderKey.senderKeyState);
              if (senderKeyBytes.length === 0) {
                throw new Error('Sender key bytes empty');
              }
              await senderKeyStore.import_sender_key(localAddress, await distId(groupId), senderKeyBytes);
            } catch (e) {
              console.warn('[Signal] Failed to import sender key, reinitializing:', e);
              await initializeSenderKey(groupId);
            }
          } else {
            await initializeSenderKey(groupId);
          }
        }
      }

      const messageBytes = new TextEncoder().encode(message);
      const encrypted = await wasmModule!.encryptGroupMessage(localAddress, await distId(groupId), messageBytes, senderKeyStore);

      try {
        const senderKeyState = await senderKeyStore.export_sender_key(localAddress, await distId(groupId));
        if (senderKeyState) {
          await storage.storeSenderKey({
            id: storage.generateSenderKeyId(groupId, currentUserId),
            groupId,
            senderUserId: currentUserId,
            senderKeyId: 0,
            senderKeyState: utils.uint8ArrayToBase64(senderKeyState),
            createdAt: Date.now(),
            updatedAt: Date.now(),
          });
        }
      } catch {
        // best-effort
      }

      return {
        type: message_type_sender_key(),
        body: encrypted,
        senderUserId: currentUserId,
        senderDeviceId: currentDeviceId,
      };
    } catch (error) {
      console.error(`[Signal] Failed to encrypt group message for ${groupId}:`, error);
      throw error;
    }
  });
}

export async function decryptGroupMessage(
  groupId: string,
  senderUserId: string,
  senderDeviceId: number,
  message: Uint8Array,
  _messageType: number,
): Promise<string> {
  return operationQueue.enqueue(async () => {
    if (!senderKeyStore) {
      throw new Error('SignalClient not initialized');
    }
    const wasmReady = await ensureWasmState();
    if (!wasmReady) {
      throw new Error('Signal WASM state not ready - reinitialization required');
    }

    try {
      const senderAddress = makeAddress(senderUserId, senderDeviceId);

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
        // best-effort
      }

      return decrypted;
    } catch (error) {
      console.error(`[Signal] Failed to decrypt group message from ${senderUserId} for ${groupId}:`, error);
      throw error;
    }
  });
}
