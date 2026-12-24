/**
 * Per-attachment AES-256-GCM encryption for the streamed media channel
 * (security-audit recommendation P1-2, Task 16 report §7).
 *
 * Mirrors the attachment design of mainstream E2EE messengers: the file is
 * encrypted with a fresh random AES-256-GCM key, the ciphertext is streamed
 * to the server (opaque to it), and the key + IV travel ONLY inside the
 * Signal-encrypted message JSON — never in any server-visible envelope.
 *
 * All primitives are WebCrypto (AES-GCM is available in every browser the
 * app supports; signal-wasm already requires the same baseline).
 */

const SUBTLE = (): SubtleCrypto => {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('WebCrypto SubtleCrypto is unavailable in this context');
  }
  return subtle;
};

// ==================== base64 helpers (URL-safe-free, standard) ====================

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const CHUNK = 0x8000; // avoid arg-count limits on large arrays
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

export function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

// ==================== Key/IV format on the wire ====================

export interface MediaKeyMaterial {
  /** Base64 32-byte AES-GCM key — stored INSIDE the encrypted message. */
  key: string;
  /** Base64 12-byte IV. */
  iv: string;
}

// ==================== Encryption (sender side) ====================

export interface EncryptedMediaPayload {
  /** The ciphertext blob — uploaded to POST /api/media as-is. */
  blob: Blob;
  /** Key material for the message JSON (inside the Signal envelope). */
  keyMaterial: MediaKeyMaterial;
  /** Hex SHA-256 of the ciphertext (integrity check header). */
  sha256: string;
}

/**
 * Encrypt a file blob for media streaming. The random key/IV are generated
 * per attachment; the plaintext never leaves this call except as the
 * return value's input copy (the caller's own Blob).
 */
export async function encryptForMediaUpload(file: Blob): Promise<EncryptedMediaPayload> {
  const key = await SUBTLE().generateKey({ name: 'AES-GCM', length: 256 }, true, [
    'encrypt',
    'decrypt',
  ]);
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));

  const plaintext = new Uint8Array(await file.arrayBuffer());
  const ciphertext: ArrayBuffer = await SUBTLE().encrypt(
    { name: 'AES-GCM', iv, tagLength: 128 },
    key,
    plaintext
  );

  const rawKey = new Uint8Array(await SUBTLE().exportKey('raw', key));
  const digest = await SUBTLE().digest('SHA-256', ciphertext);

  return {
    blob: new Blob([ciphertext], { type: 'application/octet-stream' }),
    keyMaterial: { key: bytesToBase64(rawKey), iv: bytesToBase64(iv) },
    sha256: Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join(''),
  };
}

// ==================== Decryption (receiver side) ====================

/**
 * Decrypt a downloaded media ciphertext with the key material taken from
 * the decrypted message JSON. The GCM tag is verified by WebCrypto — a
 * tampered or truncated blob throws.
 */
export async function decryptMediaBlob(
  ciphertext: ArrayBuffer,
  keyMaterial: MediaKeyMaterial
): Promise<Uint8Array> {
  const key = await SUBTLE().importKey(
    'raw',
    base64ToBytes(keyMaterial.key) as unknown as BufferSource,
    { name: 'AES-GCM' },
    false,
    ['decrypt']
  );
  const iv = base64ToBytes(keyMaterial.iv) as unknown as BufferSource;

  const plaintext: ArrayBuffer = await SUBTLE().decrypt(
    { name: 'AES-GCM', iv, tagLength: 128 },
    key,
    ciphertext
  );
  return new Uint8Array(plaintext);
}

// ==================== SHA-256 (ciphertext integrity) ====================

export async function sha256Hex(data: ArrayBuffer | Uint8Array): Promise<string> {
  const digest = await SUBTLE().digest('SHA-256', data as unknown as BufferSource);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}
