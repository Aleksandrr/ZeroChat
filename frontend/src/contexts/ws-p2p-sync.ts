/**
 * P2P sync-manager bootstrap for WebSocketContext: builds the cross-device
 * PreKey bundle fetcher and wires the manager to the WS transport with a
 * status subscription. Extracted from WebSocketContext.tsx
 * (RULES.md §1.11); logic preserved verbatim.
 */

import type React from 'react';

import type { PreKeyBundle } from '@/lib/signal/types';
import type { P2PSyncManager, SyncStatus } from '@/lib/sync';
import { createP2PSyncManager } from '@/lib/sync';
import { base64ToUint8Array } from '@/lib/utils/buffer';
import type { WebSocketClientInterface } from '@/lib/websocket';
import { chatService } from '@/services/chat';

export interface P2PSyncInitDeps {
  user: { id: string };
  deviceUuid: string;
  ws: WebSocketClientInterface;
  getSignalDeviceId: () => number | null;
  setSyncStatus: React.Dispatch<React.SetStateAction<SyncStatus>>;
  unsubsRef: React.RefObject<(() => void)[]>;
}

/**
 * Fetch the PreKeyBundle for another device of the same user — needed to
 * establish Signal Protocol sessions between own devices.
 */
async function fetchPreKeyBundle(userId: string, deviceId: number): Promise<PreKeyBundle | null> {
  try {
    const response = await chatService.getPreKeyBundle(userId, String(deviceId));

    // Convert server response to PreKeyBundle format expected by Signal Protocol
    const bundle: PreKeyBundle = {
      registrationId: response.registrationId,
      deviceId: deviceId,
      identityKey: base64ToUint8Array(response.identityKeyPub),
      signedPreKeyId: response.signedPreKey.id,
      signedPreKey: base64ToUint8Array(response.signedPreKey.pub),
      signedPreKeySignature: base64ToUint8Array(response.signedPreKey.sig),
      preKeyId: response.oneTimeEcPreKey?.id,
      preKey: response.oneTimeEcPreKey ? base64ToUint8Array(response.oneTimeEcPreKey.pub) : undefined,
      kyberPreKeyId: response.oneTimePqPreKey?.id ?? response.pqLastResortPreKey?.id,
      kyberPreKey: response.oneTimePqPreKey
        ? base64ToUint8Array(response.oneTimePqPreKey.pub)
        : response.pqLastResortPreKey
          ? base64ToUint8Array(response.pqLastResortPreKey.pub)
          : undefined,
      kyberPreKeySignature: response.oneTimePqPreKey?.sig
        ? base64ToUint8Array(response.oneTimePqPreKey.sig)
        : response.pqLastResortPreKey?.sig
          ? base64ToUint8Array(response.pqLastResortPreKey.sig)
          : undefined,
    };

    return bundle;
  } catch {
    return null;
  }
}

/** Create the P2P sync manager and subscribe to its status stream. */
export function initP2PSyncManager({
  user,
  deviceUuid,
  ws,
  getSignalDeviceId,
  setSyncStatus,
  unsubsRef,
}: P2PSyncInitDeps): P2PSyncManager {
  const manager = createP2PSyncManager({
    send: async (type, payload) => {
      await ws.sendMessage({ type, payload } as Parameters<typeof ws.sendMessage>[0]);
    },
    deviceId: deviceUuid,
    userId: user.id,
    getSignalDeviceId,
    fetchPreKeyBundle,
  });

  // Subscribe to sync status changes
  const unsub = manager.subscribeToStatus(setSyncStatus);
  unsubsRef.current.push(unsub);

  return manager;
}
