/**
 * Standalone facade exports: state accessors, cleanup, device
 * management, session/key export-import.
 * Extracted from index.ts (RULES.md §1.11).
 */

import * as core from './core';
import {
  currentDeviceId,
  currentUserId,
  distId,
  freeAllStores,
  getSignalInitialized,
  identityKeyPair,
  identityStore,
  keyCounters,
  kyberPreKeyStore,
  localAddress,
  localUuid,
  makeAddress,
  preKeyStore,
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
} from './types';
import * as utils from './utils';

// ==================== Standalone Exports ====================

export { storage };
export { core };
export { utils };

// Database initialization
export async function initSignalDB(): Promise<IDBDatabase> {
  return storage.initSignalDB();
}

// State check functions
export function isSignalInitialized(): boolean {
  return getSignalInitialized();
}

export function getCurrentUserId(): string {
  return currentUserId;
}

export function getCurrentDeviceId(): number {
  return currentDeviceId;
}

export function getLocalUuid(): string {
  return localUuid;
}

export function getLocalDeviceId(): number {
  return currentDeviceId;
}

// Message types
export const MESSAGE_TYPES = {
  PRE_KEY: 3,
  SIGNAL: 2,
  SENDER_KEY: 7,
};

// Cleanup functions
export async function cleanupSignal(): Promise<void> {
  freeAllStores();
  setSignalInitialized(false);
  setCurrentUserId('');
  setCurrentDeviceId(0);
  setLocalUuid('');
  setIdentityKeyPair(null);
  setLocalAddress(null);
}

export async function clearAllSignalData(): Promise<void> {
  await cleanupSignal();
  await storage.clearAllStores();
}

export async function isSignalStateRestorable(): Promise<boolean> {
  const state = await storage.loadSignalClientState();
  return state !== null;
}

// ==================== Device Management ====================

export async function unlinkDevice(deviceId: number): Promise<void> {
  await storage.unlinkDevice(deviceId);
}

// ==================== Orphaned Keys Cleanup ====================

export async function cleanupOrphanedIdentityKeys(currentUserId: string): Promise<void> {
  await storage.cleanupOrphanedIdentityKeys(currentUserId);
}

// ==================== Export/Import Functions ====================

export function destroySignalClient(_client?: unknown): void {
  // Backwards-compatible signature: callers used to pass a (now removed)
  // SignalClient instance. We ignore it and free the global stores.
  void _client;
  freeAllStores();
}

export async function generateSafetyNumber(
  _client: unknown,
  contactUuid: string,
  contactIdentityKey: Uint8Array,
): Promise<string> {
  if (!identityKeyPair) {
    throw new Error('SignalClient not initialized');
  }
  const W = wasmModule!;
  const contactPub = W.WasmPublicKey.deserialize(contactIdentityKey);
  const sn = W.generateSafetyNumber(localUuid, identityKeyPair.public_key, contactUuid, contactPub);
  return sn?.displayable || '';
}

export async function exportSession(
  remoteUuid: string,
  remoteDeviceId: number,
): Promise<Uint8Array | null> {
  if (!sessionStore) return null;
  try {
    const address = makeAddress(remoteUuid, remoteDeviceId);
    return (await sessionStore.export_session(address)) ?? null;
  } catch {
    return null;
  }
}

export async function importSession(
  remoteUuid: string,
  remoteDeviceId: number,
  sessionBytes: Uint8Array,
): Promise<void> {
  if (!sessionStore) {
    throw new Error('SignalClient not initialized');
  }
  const address = makeAddress(remoteUuid, remoteDeviceId);
  await sessionStore.import_session(address, sessionBytes);
}

export function getIdentityPublicKey(): Uint8Array | null {
  if (!identityKeyPair) return null;
  return identityKeyPair.public_key.serialize();
}

export async function getRegistrationId(): Promise<number> {
  if (!identityStore) return 0;
  // In v0.2.0 the identity store holds the registration ID internally.
  // We persist it in IndexedDB; read it back from there.
  const r = await storage.loadRegistration();
  return r?.registrationId ?? 0;
}

export function getNextPreKeyId(): number {
  return keyCounters.nextPreKeyId;
}

export function getNextSignedPreKeyId(): number {
  return keyCounters.nextSignedPreKeyId;
}

export function getNextKyberPreKeyId(): number {
  return keyCounters.nextKyberPreKeyId;
}

export async function exportPreKey(preKeyId: number): Promise<Uint8Array | null> {
  if (!preKeyStore) return null;
  try {
    return (await preKeyStore.export_pre_key(preKeyId)) ?? null;
  } catch {
    return null;
  }
}

export async function importPreKey(
  preKeyId: number,
  preKeyBytes: Uint8Array,
): Promise<void> {
  if (!preKeyStore) {
    throw new Error('SignalClient not initialized');
  }
  await preKeyStore.import_pre_key(preKeyId, preKeyBytes);
}

export async function exportSignedPreKey(signedPreKeyId: number): Promise<Uint8Array | null> {
  if (!signedPreKeyStore) return null;
  try {
    return (await signedPreKeyStore.export_signed_pre_key(signedPreKeyId)) ?? null;
  } catch {
    return null;
  }
}

export async function importSignedPreKey(
  signedPreKeyId: number,
  signedPreKeyBytes: Uint8Array,
): Promise<void> {
  if (!signedPreKeyStore) {
    throw new Error('SignalClient not initialized');
  }
  await signedPreKeyStore.import_signed_pre_key(signedPreKeyId, signedPreKeyBytes);
}

export async function exportKyberPreKey(kyberPreKeyId: number): Promise<Uint8Array | null> {
  if (!kyberPreKeyStore) return null;
  try {
    return (await kyberPreKeyStore.export_kyber_pre_key(kyberPreKeyId)) ?? null;
  } catch {
    return null;
  }
}

export async function importKyberPreKey(
  kyberPreKeyId: number,
  kyberPreKeyBytes: Uint8Array,
): Promise<void> {
  if (!kyberPreKeyStore) {
    throw new Error('SignalClient not initialized');
  }
  await kyberPreKeyStore.import_kyber_pre_key(kyberPreKeyId, kyberPreKeyBytes);
}

export async function exportSenderKey(distributionId: string): Promise<Uint8Array | null> {
  if (!senderKeyStore || !localAddress) return null;
  try {
    return (await senderKeyStore.export_sender_key(localAddress, await distId(distributionId))) ?? null;
  } catch {
    return null;
  }
}

export async function importSenderKey(
  distributionId: string,
  senderKeyBytes: Uint8Array,
): Promise<void> {
  if (!senderKeyStore || !localAddress) {
    throw new Error('SignalClient not initialized');
  }
  await senderKeyStore.import_sender_key(localAddress, await distId(distributionId), senderKeyBytes);
}
