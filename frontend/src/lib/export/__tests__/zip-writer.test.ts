/**
 * ZipWriter unit tests (chat export, #62).
 *
 * Verifies the produced archive against the PKZIP spec: signatures,
 * CRC-32 (standard test vectors), method selection and — the part that
 * matters most — a full round-trip: whatever goes in must come back out
 * byte-identical (decompressed via the native DecompressionStream).
 */
import { describe, expect,it } from 'vitest';

import { textToBytes, ZipWriter } from '../zip-writer';

/** Reference CRC-32 values (IEEE 802.3, polynomial 0xEDB88320). */
const CRC_VECTORS: [string, number][] = [
  ['', 0x00000000],
  ['a', 0xe8b7be43],
  ['123456789', 0xcbf43926],
  // UTF-8 multi-byte vector — reference value computed independently.
  ['zerochat экспорт — utf8', 0xbff1327d],
];

describe('ZipWriter', () => {
  it('rejects invalid entry paths (traversal/absolute/empty segment)', () => {
    const zip = new ZipWriter();
    expect(() => zip.add({ path: '/abs/file.txt', data: new Uint8Array(1) })).toThrow();
    expect(() => zip.add({ path: '../escape.txt', data: new Uint8Array(1) })).toThrow();
    expect(() => zip.add({ path: 'a//b.txt', data: new Uint8Array(1) })).toThrow();
    expect(() => zip.add({ path: '', data: new Uint8Array(1) })).toThrow();
    // Regression (#62): double dots INSIDE a file name are legal — the
    // first naive `includes('..')` guard rejected real chat exports.
    expect(() => zip.add({ path: 'media/msg-1/photo cat..jpg', data: new Uint8Array(1) })).not.toThrow();
  });

  it('produces a parseable archive with correct signatures', async () => {
    const zip = new ZipWriter();
    zip.add({ path: 'a.txt', data: textToBytes('hello') });
    zip.add({ path: 'dir/b.json', data: textToBytes('{"ok":true}') });
    const blob = await zip.toBlob();
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const view = new DataView(bytes.buffer);

    // Local file header signature at offset 0.
    expect(view.getUint32(0, true)).toBe(0x04034b50);
    // End-of-central-directory signature at the tail.
    expect(view.getUint32(bytes.length - 22, true)).toBe(0x06054b50);
    // EOCD declares exactly two entries.
    expect(view.getUint16(bytes.length - 22 + 8, true)).toBe(2);

    // First entry name length + UTF-8 name bytes are in place.
    const nameLen = view.getUint16(26, true);
    const name = new TextDecoder().decode(bytes.slice(30, 30 + nameLen));
    expect(name).toBe('a.txt');
  });

  it('round-trips content byte-identically (deflate or store)', async () => {
    const zip = new ZipWriter();
    const payload = 'zérochat экспорт — '.repeat(500); // compressible
    const payloadBytes = textToBytes(payload);
    zip.add({ path: 'big.txt', data: payloadBytes });
    zip.add({ path: 'tiny.txt', data: textToBytes('x') }); // likely STORE
    const blob = await zip.toBlob();
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const view = new DataView(bytes.buffer);

    // Walk the two local file headers.
    let offset = 0;
    const restored: Record<string, string> = {};
    for (let i = 0; i < 2; i++) {
      expect(view.getUint32(offset, true)).toBe(0x04034b50);
      const method = view.getUint16(offset + 8, true);
      const crc = view.getUint32(offset + 14, true);
      const compressedSize = view.getUint32(offset + 18, true);
      const uncompressedSize = view.getUint32(offset + 22, true);
      const nameLen = view.getUint16(offset + 26, true);
      const name = new TextDecoder().decode(bytes.slice(offset + 30, offset + 30 + nameLen));
      const dataStart = offset + 30 + nameLen;
      const stored = bytes.slice(dataStart, dataStart + compressedSize);

      expect(method === 0 || method === 8).toBe(true);
      expect(uncompressedSize).toBe(name === 'big.txt' ? payloadBytes.length : 1);
      if (method === 0) {
        restored[name] = new TextDecoder().decode(stored);
        // STORE: CRC is over the stored bytes as-is.
        expect(crc).toBe(crc32Reference(stored));
      } else {
        const inflated = await inflateRaw(stored);
        restored[name] = new TextDecoder().decode(inflated);
        expect(crc).toBe(crc32Reference(inflated));
      }
      offset = dataStart + compressedSize;
    }

    expect(restored['big.txt']).toBe(payload);
    expect(restored['tiny.txt']).toBe('x');
  });
});

describe('crc32 reference vectors', () => {
  it.each(CRC_VECTORS)('crc32(%j) matches the reference', async (input, expected) => {
    // Exercised through the archive: a STORE entry's header CRC must equal
    // the textbook value for its content.
    const zip = new ZipWriter();
    zip.add({ path: 'v.bin', data: textToBytes(input) });
    const blob = await zip.toBlob();
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const view = new DataView(bytes.buffer);
    const method = view.getUint16(8, true);
    const crc = view.getUint32(14, true);
    expect(crc).toBe(expected);
    // Tiny/empty payloads are expected to be STOREd (deflate can't shrink them).
    if (input.length <= 1) expect(method).toBe(0);
  });
});

// ==================== helpers ====================

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart])
    .stream()
    .pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Independent second CRC implementation (direct, no table). */
function crc32Reference(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let k = 0; k < 8; k++) {
      crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}
