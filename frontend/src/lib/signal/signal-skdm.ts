/**
 * SenderKey distribution message (SKDM) create/process/export.
 * Extracted from index.ts (RULES.md §1.11).
 */

import { initializeSenderKeyInner } from './signal-group-ops';
import {
  currentUserId,
  distId,
  localAddress,
  localUuid,
  makeAddress,
  operationQueue,
  senderKeyStore,
  wasmModule,
} from './signal-runtime';
import * as storage from './storage';
import type {
} from './types';
import * as utils from './utils';

// ==================== Sender Key Distribution Functions ====================

export async function createSenderKeyDistribution(
  groupId: string,
  senderUserId: string,
  _recipientId: string,
  _recipientDeviceId: number,
): Promise<{ distributionId: string; message: Uint8Array } | null> {
  return operationQueue.enqueue(async () => {
    if (!senderKeyStore || !localAddress) {
      throw new Error('SignalClient not initialized');
    }
    if (!localUuid) {
      throw new Error('Local UUID not available');
    }

    try {
      const existingKey = await storage.getSenderKey(groupId, senderUserId);
      if (!existingKey) {
        // DEADLOCK FIX (iter #68): Inner (queue-free) form — we are inside
        // an enqueued operation; the wrapper would nest a second enqueue
        // on the non-reentrant mutex and hang the pipeline forever.
        await initializeSenderKeyInner(senderUserId, groupId);
      }

      const distributionId = groupId;
      const skdm = await wasmModule!.createSenderKeyDistribution(localAddress, await distId(distributionId), senderKeyStore);
      return { distributionId, message: skdm };
    } catch (error) {
      console.error(`[Signal] Failed to create SKDM for group ${groupId}:`, error);
      return null;
    }
  });
}

export async function processSenderKeyDistribution(
  groupId: string,
  senderUserId: string,
  senderDeviceId: number,
  skdm: Uint8Array,
  _senderPublicKey?: Uint8Array,
): Promise<boolean> {
  return operationQueue.enqueue(async () => {
    if (!senderKeyStore) {
      throw new Error('SignalClient not initialized');
    }
    if (!localUuid) {
      throw new Error('Local UUID not available');
    }

    try {
      const senderAddress = makeAddress(senderUserId, senderDeviceId);
      await wasmModule!.processSenderKeyDistribution(senderAddress, skdm, senderKeyStore);

      const exportedState = await senderKeyStore.export_sender_key(senderAddress, await distId(groupId));
      if (exportedState) {
        await storage.storeSenderKey({
          id: storage.generateSenderKeyId(groupId, senderUserId),
          groupId,
          senderUserId,
          senderKeyId: 0,
          senderKeyState: utils.uint8ArrayToBase64(exportedState),
          createdAt: Date.now(),
          updatedAt: Date.now(),
        });
      }

      return true;
    } catch (error) {
      console.error(`[Signal] Failed to process SKDM for group ${groupId}:`, error);
      return false;
    }
  });
}

export async function exportSenderKeyDistribution(groupId: string): Promise<{
  distributionId: string;
  senderKeyId: number;
  senderKeyBytes: Uint8Array;
} | null> {
  return operationQueue.enqueue(async () => {
    if (!senderKeyStore || !localAddress) {
      throw new Error('SignalClient not initialized');
    }
    if (!currentUserId) {
      throw new Error('Current user ID not available');
    }

    try {
      const senderKey = await storage.getSenderKey(groupId, currentUserId);
      if (!senderKey) {
        // DEADLOCK FIX (iter #68): Inner (queue-free) form — see
        // createSenderKeyDistribution above for the rationale.
        await initializeSenderKeyInner(currentUserId, groupId);
        return null;
      }

      const distributionId = groupId;
      const senderKeyBytes = await senderKeyStore.export_sender_key(localAddress, await distId(distributionId));
      if (!senderKeyBytes) return null;

      return {
        distributionId,
        senderKeyId: senderKey.senderKeyId,
        senderKeyBytes,
      };
    } catch (error) {
      console.error(`[Signal] Failed to export Sender Key distribution for group ${groupId}:`, error);
      return null;
    }
  });
}
