/**
 * Structural interface for the legacy (v0.1.x-style) per-client WASM API.
 *
 * signal-wasm >= 0.2 removed the monolithic SignalClient class in favour of
 * module-level functions over in-memory stores. The core shims
 * (double-ratchet / x3dh / pqxdh) still accept client-style objects so old
 * callers and unit-test mocks keep working; this interface pins the exact
 * surface those shims touch.
 *
 * All members are optional and the client itself may be null: the shims
 * treat a missing client as "not initialized" and a missing method as
 * "not supported" (see the per-method guards and their unit tests).
 *
 * Production code uses the typed facade in `@/lib/signal` (index.ts), which
 * calls the module-level functions directly — this type exists ONLY for the
 * compatibility shims below and their tests.
 */

import type { PreKeyBundle } from '../types';

/** Минимальная форма pre-ключа, читаемая шимами. */
export interface LegacyPreKeyLike {
  id: number;
  public_key: Uint8Array;
  record?: Uint8Array;
}

/** Signed pre-key: как LegacyPreKeyLike, плюс подпись. */
export interface LegacySignedPreKeyLike extends LegacyPreKeyLike {
  signature: Uint8Array;
}

/** Kyber pre-key (ML-KEM-1024): record обязателен. */
export interface LegacyKyberPreKeyLike {
  id: number;
  public_key: Uint8Array;
  signature: Uint8Array;
  record: Uint8Array;
}

/** Результат encrypt_message в легаси-форме. */
export interface LegacyEncryptedResult {
  message_type: number;
  body: Uint8Array;
}

export interface LegacySignalClient {
  // === double-ratchet ===
  encrypt_message?(
    recipientId: string,
    recipientDeviceId: number,
    plaintext: Uint8Array,
  ): Promise<LegacyEncryptedResult>;
  decrypt_message?(
    senderId: string,
    senderDeviceId: number,
    ciphertext: Uint8Array,
    messageType: number,
  ): Promise<Uint8Array>;
  has_session?(recipientId: string, deviceId: number): boolean;
  export_session?(recipientId: string, deviceId: number): Uint8Array | null;
  import_session?(
    recipientId: string,
    deviceId: number,
    sessionBytes: Uint8Array,
  ): Promise<void>;
  archive_session?(recipientId: string, deviceId: number): Promise<void>;

  // === x3dh / pqxdh ===
  /** camelCase-фасад высокого уровня (предпочтителен, если есть). */
  processPreKeyBundle?(
    recipientId: string,
    recipientDeviceId: number,
    bundle: PreKeyBundle,
  ): Promise<void>;
  /** Легаси v0.1.x-путь: 13 позиционных аргументов. */
  process_pre_key_bundle?(...args: unknown[]): Promise<void>;
  generatePreKeyBundle?(): PreKeyBundle;
  generate_pre_keys?(count: number): LegacyPreKeyLike[];
  generate_signed_pre_key?(): LegacySignedPreKeyLike;
  generate_kyber_pre_key?(): LegacyKyberPreKeyLike;
  get_identity_public_key?(): Uint8Array;
  get_registration_id?(): number;
  export_kyber_pre_key?(keyId: number): Uint8Array | null;
  import_kyber_pre_key?(keyId: number, record: Uint8Array): Promise<void>;
}
