import { describe, expect, it } from 'vitest';

import {
  base64ToBytes,
  bytesToBase64,
  decryptMediaBlob,
  encryptForMediaUpload,
  sha256Hex,
} from '@/lib/media/media-crypto';

describe('media-crypto (audit rec. P1-2)', () => {
  it('base64 helpers round-trip binary data', () => {
    const bytes = new Uint8Array([0, 1, 2, 250, 251, 255]);
    expect(base64ToBytes(bytesToBase64(bytes))).toEqual(bytes);
  });

  it('bytesToBase64 handles large arrays (chunked path)', () => {
    const bytes = new Uint8Array(50_000).map((_, i) => i % 251);
    expect(base64ToBytes(bytesToBase64(bytes))).toEqual(bytes);
  });

  it('encrypt → decrypt round-trips a media blob', async () => {
    const plaintext = new Uint8Array(Array.from({ length: 4096 }, (_, i) => i % 251));
    const file = new Blob([plaintext.buffer as ArrayBuffer], { type: 'application/octet-stream' });

    const encrypted = await encryptForMediaUpload(file);

    // The ciphertext differs from the plaintext and carries a real digest.
    const ciphertext = new Uint8Array(await encrypted.blob.arrayBuffer());
    expect(ciphertext.length).toBeGreaterThanOrEqual(plaintext.length); // + GCM tag
    expect(encrypted.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(await sha256Hex(ciphertext)).toBe(encrypted.sha256);

    // Decrypt with the exported key material.
    const decrypted = await decryptMediaBlob(
      ciphertext.buffer.slice(ciphertext.byteOffset, ciphertext.byteOffset + ciphertext.byteLength) as ArrayBuffer,
      encrypted.keyMaterial
    );
    expect(decrypted).toEqual(plaintext);
  });

  it('each encryption uses a fresh key and IV', async () => {
    const file = new Blob(['same plaintext']);
    const a = await encryptForMediaUpload(file);
    const b = await encryptForMediaUpload(file);
    expect(a.keyMaterial.key).not.toBe(b.keyMaterial.key);
    expect(a.keyMaterial.iv).not.toBe(b.keyMaterial.iv);
    expect(a.sha256).not.toBe(b.sha256); // different keys → different ciphertext
  });

  it('a tampered ciphertext fails GCM authentication', async () => {
    const file = new Blob(['integrity matters']);
    const encrypted = await encryptForMediaUpload(file);
    const ciphertext = new Uint8Array(await encrypted.blob.arrayBuffer());
    ciphertext.set([(ciphertext[0] ?? 0) ^ 0xff], 0); // flip one bit

    await expect(
      decryptMediaBlob(
        ciphertext.buffer.slice(ciphertext.byteOffset, ciphertext.byteOffset + ciphertext.byteLength) as ArrayBuffer,
        encrypted.keyMaterial
      )
    ).rejects.toThrow();
  });

  it('a wrong key cannot decrypt', async () => {
    const file = new Blob(['secret media']);
    const a = await encryptForMediaUpload(file);
    const b = await encryptForMediaUpload(new Blob(['other']));

    const ciphertext = await a.blob.arrayBuffer();
    await expect(decryptMediaBlob(ciphertext, b.keyMaterial)).rejects.toThrow();
  });
});
