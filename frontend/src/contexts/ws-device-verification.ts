/**
 * Device-verification handler for the Command Bus: when another device
 * requests verification, generates the 6-digit code, hashes it with
 * Argon2id and confirms the hash with the backend (the code itself is
 * shown to the user by the UI layer via the devices API).
 * Extracted from WebSocketContext.tsx (RULES.md §1.11); logic verbatim.
 */

import { argon2id } from '@noble/hashes/argon2.js';

import type { SignalContextType } from '@/contexts/SignalContext';
import { confirmVerificationCode, VERIFICATION_SALT } from '@/services/devices/api';

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('');
}

export interface DeviceVerificationDeps {
  user: { id: string } | null;
  signal: Pick<SignalContextType, 'getDeviceId'>;
}

/** Build the command-bus event handler for device.verification_request. */
export function createDeviceVerificationHandler({ user, signal }: DeviceVerificationDeps) {
  return async (event: { commandType: string; payload: unknown }): Promise<void> => {
    if (event.commandType !== 'device.verification_request') {
      return;
    }
    try {
      const { payload } = event;
      const verificationPayload = payload as { newDeviceId: string; newDeviceName: string };

      if (!user) {
        console.error('[WebSocketContext] No user, cannot process verification request');
        return;
      }

      const currentDeviceId = localStorage.getItem('device-id');
      if (!currentDeviceId) {
        console.error('[WebSocketContext] No device-id in localStorage');
        return;
      }

      const signalDeviceId = signal.getDeviceId();
      if (signalDeviceId === null) {
        console.error('[WebSocketContext] No signal device id');
        return;
      }

      // Generate 6-digit code
      const randomValue = crypto.getRandomValues(new Uint32Array(1))[0] ?? 0;
      const code = String(randomValue % 900000 + 100000);

      // Hash with Argon2id
      const password = new TextEncoder().encode(code);
      const hash = argon2id(password, VERIFICATION_SALT, {
        t: 3,
        m: 65536,
        p: 1,
        dkLen: 32,
        maxmem: 2 ** 32 - 1,
      });
      const codeHash = bytesToHex(hash);

      // Store hash on backend
      try {
        await confirmVerificationCode(currentDeviceId, codeHash, verificationPayload.newDeviceId);
      } catch (error) {
        console.error('[Verification] Failed to confirm verification code:', error);
        throw error;
      }
    } catch (error) {
      console.error('[Verification] Failed to handle verification request:', error);
    }
  };
}
