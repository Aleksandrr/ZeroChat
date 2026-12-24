/**
 * SignalProtocol — the stateful facade over signal-wasm.
 *
 * Decomposed (RULES.md §1.11): group SenderKey operations live in
 * signal-group-ops.ts and identity/prekey generation in
 * signal-identity.ts; this class delegates 1:1 to them.
 */

import {
  addSenderKeyOp,
  decryptGroupMessageOp,
  encryptGroupMessageOp,
  initializeSenderKeyOp,
} from './signal-group-ops';
import {
  generateAndStoreKyberPreKeyOp,
  generateAndStorePreKeysOp,
  generateAndStoreSignedPreKeyOp,
  generateIdentityOp,
  restoreIdentityOp,
} from './signal-identity';
import { ensureSessionLoaded } from './signal-keys';
import type { SignalClientStoresBag } from './signal-runtime';
import {
  currentDeviceId,
  currentUserId,
  decryptionFailures,
  freeAllStores,
  generate_uuid,
  getSignalInitialized,
  identityKeyPair,
  identityStore,
  keyCounters,
  kyberPreKeyStore,
  loadSignalModule,
  localAddress,
  localUuid,
  makeAddress,
  markSessionRecovery,
  operationQueue,
  plaintextOf,
  preKeyStore,
  requireIdentityStore,
  requireKyberPreKeyStore,
  requireLocalAddress,
  requirePreKeyStore,
  requireSessionStore,
  requireSignedPreKeyStore,
  saveSession,
  senderKeyStore,
  sessionStore,
  setCurrentDeviceId,
  setCurrentUserId,
  setIdentityKeyPair,
  setLocalAddress,
  setLocalUuid,
  setSignalInitialized,
  signedPreKeyStore,
  wasmModule,
} from './signal-runtime';
import * as storage from './storage';
import type {
  DecryptedMessage,
  EncryptedMessage,
  PreKeyBundle,
} from './types';
import * as utils from './utils';

// ==================== SignalProtocol Class ====================

/**
 * Main Signal Protocol façade. Preserves the v0.1.x method signatures
 * so callers (SignalContext.tsx, hooks, services) don't change.
 */
export class SignalProtocol {
  private _userId = '';
  private _deviceId = 0;
  private _uuid = '';

  /**
   * Синхронизирует состояние экземпляра с module-level состоянием фасада.
   * Раньше standalone-функции писали приватные поля извне через as any.
   */
  syncState(userId: string, deviceId: number, uuid: string): void {
    this._userId = userId;
    this._deviceId = deviceId;
    this._uuid = uuid;
  }

  async initializeSenderKey(groupId: string): Promise<Uint8Array> {
    return initializeSenderKeyOp(this._userId, groupId);
  }

  async addSenderKey(
    groupId: string,
    senderUserId: string,
    senderKeyId: number,
    senderKeyState: string,
  ): Promise<void> {
    return addSenderKeyOp(groupId, senderUserId, senderKeyId, senderKeyState);
  }

  async encryptGroupMessage(groupId: string, message: string): Promise<EncryptedMessage> {
    return encryptGroupMessageOp(this._userId, this._deviceId, groupId, message);
  }

  async decryptGroupMessage(
    groupId: string,
    senderUserId: string,
    senderDeviceId: number,
    message: Uint8Array,
    messageType: number,
  ): Promise<string> {
    return decryptGroupMessageOp(this._deviceId, groupId, senderUserId, senderDeviceId, message, messageType);
  }

  async initialize(
    userId: string,
    registrationId: number,
    identityKey?: { publicKey: Uint8Array; privateKey: Uint8Array },
  ): Promise<void> {
    if (getSignalInitialized()) {
      return;
    }

    await loadSignalModule();
    setCurrentUserId(userId);
    this._userId = userId;

    await storage.initSignalDB();
    setCurrentDeviceId(await storage.getOrCreateDeviceId());
    this._deviceId = currentDeviceId;

    const storedUuid = await storage.loadLocalDeviceUuid();
    if (storedUuid && typeof storedUuid === 'string') {
      setLocalUuid(storedUuid);
    } else {
      if (storedUuid) {
        console.warn('[Signal] Clearing invalid stored UUID (was', typeof storedUuid, ')');
        await storage.storeLocalDeviceUuid('');
      }
      setLocalUuid(utils.bytesToUuid(generate_uuid()));
      await storage.storeLocalDeviceUuid(localUuid);
    }
    this._uuid = localUuid;

    try {
      if (identityKey?.publicKey.length && identityKey?.privateKey.length) {
        await restoreIdentityOp(registrationId, identityKey);
      } else {
        await generateIdentityOp(registrationId);
      }

      setSignalInitialized(true);
      await this.saveState();
    } catch (error) {
      console.error('[Signal] Initialization failed:', error);
      throw error;
    }
  }

  async processPreKeyBundle(
    recipientId: string,
    recipientDeviceId: number,
    bundle: PreKeyBundle,
  ): Promise<void> {
    const sessionStore = requireSessionStore();
    const identityStore = requireIdentityStore();
    const localAddress = requireLocalAddress();

    return operationQueue.enqueue(async () => {
      const W = wasmModule!;
      const recipientAddress = new W.WasmProtocolAddress(recipientId, recipientDeviceId);
      const identityKey = W.WasmPublicKey.deserialize(bundle.identityKey);
      const signedPreKey = W.WasmPublicKey.deserialize(bundle.signedPreKey);

      await W.processPreKeyBundle(
        recipientAddress,
        localAddress,
        bundle.registrationId,
        identityKey,
        bundle.signedPreKeyId,
        signedPreKey,
        bundle.signedPreKeySignature,
        bundle.preKeyId ?? undefined,
        bundle.preKey ?? undefined,
        bundle.kyberPreKeyId ?? 0,
        bundle.kyberPreKey ?? new Uint8Array(0),
        bundle.kyberPreKeySignature ?? new Uint8Array(0),
        sessionStore,
        identityStore,
      );

      await saveSession(recipientId, recipientDeviceId);
    });
  }

  async hasSession(remoteUuid: string, remoteDeviceId: number): Promise<boolean> {
    if (!sessionStore) return false;

    try {
      const address = makeAddress(remoteUuid, remoteDeviceId);
      const inWasm = await sessionStore.has_session(address);
      if (inWasm) return true;

      // Fall back to IndexedDB (session exists there but not loaded yet).
      if (localUuid) {
        const sessionRecord = await storage.loadSessionRecord(localUuid, remoteUuid, remoteDeviceId);
        if (sessionRecord?.record && sessionRecord.record.length > 0) {
          return true;
        }
      }
      return false;
    } catch {
      return false;
    }
  }

  async archiveSession(remoteUuid: string, remoteDeviceId: number): Promise<void> {
    if (!sessionStore) {
      throw new Error('Signal client not initialized');
    }
    const address = makeAddress(remoteUuid, remoteDeviceId);
    try {
      await sessionStore.archive_session(address);
    } catch {
      // best-effort
    }
    await storage.deleteSession(remoteUuid, remoteDeviceId);
  }

  async encryptMessage(
    recipientId: string,
    recipientDeviceId: number,
    plaintext: string | Uint8Array,
  ): Promise<EncryptedMessage> {
    const sessionStore = requireSessionStore();
    const identityStore = requireIdentityStore();
    const localAddress = requireLocalAddress();

    return operationQueue.enqueue(async () => {
      const messageBytes =
        typeof plaintext === 'string' ? new TextEncoder().encode(plaintext) : plaintext;

      // Import session from IndexedDB if needed.
      await ensureSessionLoaded(recipientId, recipientDeviceId);

      const recipientAddress = makeAddress(recipientId, recipientDeviceId);
      const ciphertext = await wasmModule!.encryptMessage(
        messageBytes,
        recipientAddress,
        localAddress,
        sessionStore,
        identityStore,
      );

      await saveSession(recipientId, recipientDeviceId);

      return {
        type: ciphertext.message_type ?? 1,
        body: ciphertext.body,
        senderUserId: this.userId,
        senderDeviceId: this.deviceId,
      };
    });
  }

  async decryptMessage(
    senderId: string,
    senderDeviceId: number,
    encrypted: EncryptedMessage,
  ): Promise<DecryptedMessage> {
    const sessionStore = requireSessionStore();
    const identityStore = requireIdentityStore();
    const localAddress = requireLocalAddress();
    const preKeyStore = requirePreKeyStore();
    const signedPreKeyStore = requireSignedPreKeyStore();
    const kyberPreKeyStore = requireKyberPreKeyStore();

    return operationQueue.enqueue(async () => {
      const senderAddress = makeAddress(senderId, senderDeviceId);

      // For SignalMessage (type 2) we need an existing session.
      if (encrypted.type === 2) {
        await ensureSessionLoaded(senderId, senderDeviceId);
      } else if (encrypted.type === 3) {
        // PreKeyMessage establishes a new session. Archive any existing one.
        let hasExisting = false;
        try {
          hasExisting = await sessionStore.has_session(senderAddress);
        } catch {
          // no session — has_session may throw, treat as absent
        }
        if (hasExisting) {
          try {
            await sessionStore.archive_session(senderAddress);
          } catch {
            // best-effort
          }
        }
      }

      const key = `${senderId}.${senderDeviceId}`;
      const currentFailures = decryptionFailures.get(key) ?? 0;

      try {
        const decrypted = await wasmModule!.decryptMessage(
          encrypted.body,
          encrypted.type ?? 3,
          senderAddress,
          localAddress,
          sessionStore,
          identityStore,
          preKeyStore,
          signedPreKeyStore,
          kyberPreKeyStore,
        );

        decryptionFailures.delete(key);
        await saveSession(senderId, senderDeviceId);

        const plaintextBytes = plaintextOf(decrypted);
        return {
          type: encrypted.type,
          body: plaintextBytes,
          senderUserId: senderId,
          senderDeviceId,
        };
      } catch (error) {
        console.error(`[Signal] Decryption failed for ${senderId}.${senderDeviceId}:`, error);
        decryptionFailures.set(key, currentFailures + 1);

        if (encrypted.type === 2 && currentFailures >= 2) {
          await storage.deleteSession(senderId, senderDeviceId);
          decryptionFailures.delete(key);
          const sessionError = new Error('Session corrupted - new PreKeyMessage required');
          markSessionRecovery(sessionError, 'SESSION_CORRUPTED');
          throw sessionError;
        }

        if (encrypted.type === 3) {
          await storage.deleteSession(senderId, senderDeviceId);
          decryptionFailures.delete(key);
          const preKeyError = new Error('Cannot decrypt PreKeyMessage: prekeys not found in WASM');
          markSessionRecovery(preKeyError, 'PREKEY_NOT_FOUND');
          throw preKeyError;
        }

        throw error;
      }
    });
  }

  async generatePreKeyBundle(): Promise<PreKeyBundle> {
    if (!identityKeyPair || !identityStore) {
      throw new Error('Signal client not initialized');
    }

    const identityKeyPub = identityKeyPair.public_key.serialize();
    const registrationId = await storage.loadRegistration().then(r => r?.registrationId ?? 1);

    const preKeys = await generateAndStorePreKeysOp(1);
    const signedPreKey = await generateAndStoreSignedPreKeyOp();
    const kyberPreKey = await generateAndStoreKyberPreKeyOp();

    const preKey = preKeys[0];

    return {
      registrationId,
      deviceId: this._deviceId,
      identityKey: identityKeyPub,
      preKeyId: preKey?.id,
      preKey: preKey?.public_key,
      signedPreKeyId: signedPreKey?.id,
      signedPreKey: signedPreKey?.public_key,
      signedPreKeySignature: signedPreKey?.signature,
      kyberPreKeyId: kyberPreKey?.id,
      kyberPreKey: kyberPreKey?.public_key,
      kyberPreKeySignature: kyberPreKey?.signature,
    };
  }

  async generateSafetyNumber(
    contactUuid: string,
    contactIdentityKey: Uint8Array,
  ): Promise<string> {
    if (!identityKeyPair) {
      throw new Error('Signal client not initialized');
    }
    const W = wasmModule!;
    const contactPub = W.WasmPublicKey.deserialize(contactIdentityKey);
    const sn = W.generateSafetyNumber(localUuid, identityKeyPair.public_key, contactUuid, contactPub);
    return sn?.displayable || '';
  }

  private async saveState(): Promise<void> {
    if (!identityKeyPair) return;
    await storage.saveSignalClientState({
      userId: currentUserId,
      identityKeyPair: {
        publicKey: identityKeyPair.public_key.serialize(),
        privateKey: identityKeyPair.private_key.serialize(),
      },
      registrationId: await storage.loadRegistration().then(r => r?.registrationId ?? 1),
      deviceId: currentDeviceId,
      nextPreKeyId: keyCounters.nextPreKeyId,
      nextSignedPreKeyId: keyCounters.nextSignedPreKeyId,
      nextKyberPreKeyId: keyCounters.nextKyberPreKeyId,
      localDeviceUuid: localUuid,
    });
  }

  async cleanup(): Promise<void> {
    freeAllStores();
    setSignalInitialized(false);
    setCurrentUserId('');
    setCurrentDeviceId(0);
    setLocalUuid('');
    setIdentityKeyPair(null);
    setLocalAddress(null);
  }

  get initialized(): boolean {
    return getSignalInitialized();
  }

  get userId(): string {
    return currentUserId;
  }

  get deviceId(): number {
    return currentDeviceId;
  }

  get uuid(): string {
    return localUuid;
  }

  get client_(): SignalClientStoresBag {
    // Backwards-compatible accessor (returns the in-memory store bag).
    return {
      identityStore,
      sessionStore,
      preKeyStore,
      signedPreKeyStore,
      kyberPreKeyStore,
      senderKeyStore,
      identityKeyPair,
      localAddress,
    };
  }
}
