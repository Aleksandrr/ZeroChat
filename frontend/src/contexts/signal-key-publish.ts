/**
 * Signal key publication flows used during SignalContext initialization:
 * publishing freshly generated keys (new device / key rotation) and the
 * server-key-sync recovery path (server DB reset, client keys intact).
 * Extracted from SignalContext.tsx (RULES.md §1.11).
 */

import * as signal from '@/lib/signal';
import { uint8ArrayToBase64 } from '@/lib/utils/buffer';
import { publishSignalKeys, refreshDeviceToken } from '@/services/auth';
import { chatService } from '@/services/chat';

/** Publish the fresh key bundle produced by initializeSignalWithRestore. */
export async function publishGeneratedKeys(
  userId: string,
  keysForPublishing: NonNullable<signal.SignalInitializationResult['keysForPublishing']>,
  isMounted: () => boolean,
): Promise<void> {
  const { preKeys, signedPreKeys, kyberPreKeys, identityKey, registrationId, deviceId } = keysForPublishing;

  // Identity PoP (2026-12-23): prove possession of the identity private key
  // over the canonical challenge; the server rejects unsigned publishes.
  const spkPub = signedPreKeys[0]?.publicKey || '';
  const popSignature = signal.signPopChallenge(userId, deviceId ?? null, identityKey, spkPub);

  const publishResult = await publishSignalKeys({
    userId,
    deviceId: deviceId ?? null,
    registrationId,
    identityKey,
    preKeys: preKeys.map(pk => ({
      id: pk.id,
      publicKey: pk.publicKey,
    })),
    signedPreKey: {
      id: signedPreKeys[0]?.id || 0,
      publicKey: spkPub,
      signature: signedPreKeys[0]?.signature || '',
    },
    kyberPreKey: {
      id: kyberPreKeys[0]?.id || 0,
      publicKey: kyberPreKeys[0]?.publicKey || '',
      signature: kyberPreKeys[0]?.signature || '',
    },
    popSignature,
  });

  // Check if component is still mounted before continuing
  if (!isMounted()) return;

  // If server created a new device, refresh JWT with new deviceId
  if (publishResult.newDeviceId) {
    await refreshDeviceToken(publishResult.newDeviceId);
  }

  // Wait for signalDeviceId to propagate
  await new Promise(resolve => setTimeout(resolve, 500));
}

/**
 * SERVER KEY SYNC FIX: after restore, check whether our keys exist on the
 * server. Handles the case where the server DB was reset but the client
 * still has valid keys — regenerate a bundle and republish it.
 */
export async function republishMissingKeys(
  userId: string,
  isMounted: () => boolean,
): Promise<void> {
  try {
    const myDevices = await chatService.getRecipientDevices(userId);
    if (myDevices.length === 0) {
      // Generate fresh bundle from existing client
      const bundle = await signal.generatePreKeyBundle();
      if (!bundle) {
        throw new Error('Failed to generate PreKey bundle for republish');
      }

      const identityKeyB64 = uint8ArrayToBase64(bundle.identityKey);
      const spkPubB64 = uint8ArrayToBase64(bundle.signedPreKey);
      const popSignature = signal.signPopChallenge(
        userId,
        bundle.deviceId ?? null,
        identityKeyB64,
        spkPubB64,
      );
      const publishResult = await publishSignalKeys({
        userId,
        deviceId: bundle.deviceId ?? null,
        registrationId: bundle.registrationId,
        identityKey: identityKeyB64,
        preKeys: bundle.preKeyId ? [{
          id: bundle.preKeyId,
          publicKey: uint8ArrayToBase64(bundle.preKey!),
        }] : [],
        signedPreKey: {
          id: bundle.signedPreKeyId,
          publicKey: spkPubB64,
          signature: uint8ArrayToBase64(bundle.signedPreKeySignature),
        },
        kyberPreKey: {
          id: bundle.kyberPreKeyId ?? 0,
          publicKey: uint8ArrayToBase64(bundle.kyberPreKey ?? new Uint8Array(0)),
          signature: uint8ArrayToBase64(bundle.kyberPreKeySignature ?? new Uint8Array(0)),
        },
        popSignature,
      });

      // Check if component is still mounted before continuing
      if (!isMounted()) return;

      // If server returned new deviceId, update token
      if (publishResult.newDeviceId) {
        await refreshDeviceToken(publishResult.newDeviceId);
      }
    }
  } catch (error) {
    console.warn('[SignalContext] Failed to check/republish keys after restore:', error);
  }
}
