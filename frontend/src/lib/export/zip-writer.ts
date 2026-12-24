/**
 * Minimal dependency-free ZIP writer (chat export, directive 2026-09-24).
 *
 * Why hand-rolled instead of JSZip: the bundle budget is 204 KB and the
 * export must stay a lazy-loaded chunk — a full zip library (+10–15 KB)
 * buys nothing we need. This writer implements the classic PKZIP format:
 *
 *   [local file header][data]…[central directory][end-of-central-directory]
 *
 * - Compression: DEFLATE via the native `CompressionStream('deflate-raw')`
 *   (Chrome 80+/Firefox 113+/Safari 16.4+), with automatic STORE fallback
 *   (method 0, no compression) where the API is unavailable.
 * - File names are UTF-8 (general-purpose flag bit 11).
 * - Everything is little-endian per the spec; sizes are Uint32 (files up
 *   to 4 GB per entry — far beyond any chat export).
 */

// ==================== CRC-32 ====================

/** Standard CRC-32 (polynomial 0xEDB88320), table-driven. */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

// ==================== Deflate ====================

const DEFLATE_SUPPORTED = typeof CompressionStream !== 'undefined';

/** Compress with raw DEFLATE; resolves to `null` when unsupported. */
async function deflateRaw(bytes: Uint8Array): Promise<Uint8Array | null> {
  if (!DEFLATE_SUPPORTED) return null;
  try {
    const stream = new Blob([bytes as BlobPart])
      .stream()
      .pipeThrough(new CompressionStream('deflate-raw'));
    const buffer = await new Response(stream).arrayBuffer();
    const compressed = new Uint8Array(buffer);
    // A degenerate deflate stream can expand tiny payloads — STORE is
    // cheaper then (also guards empty inputs).
    return compressed.length < bytes.length ? compressed : null;
  } catch {
    return null;
  }
}

// ==================== DOS date/time ====================

/** ZIP DOS timestamp: seconds/2 granularity, 1980+ epoch. */
function dosDateTime(date: Date): { time: number; date: number } {
  const year = Math.max(date.getUTCFullYear(), 1980);
  return {
    time:
      (date.getUTCHours() << 11) |
      (date.getUTCMinutes() << 5) |
      (Math.floor(date.getUTCSeconds() / 2) & 0x1f),
    date: ((year - 1980) << 9) | ((date.getUTCMonth() + 1) << 5) | date.getUTCDate(),
  };
}

// ==================== Entry model ====================

export interface ZipEntryInput {
  /** Archive-internal path, e.g. `media/msg-1/photo.jpg`. */
  path: string;
  /** Raw (uncompressed) content. */
  data: Uint8Array;
  /** Store timestamp; defaults to "now". */
  modifiedAt?: Date;
}

interface ZipEntry {
  path: string;
  raw: Uint8Array;
  compressed: Uint8Array | null; // null → STORE
  method: number; // 8 deflate | 0 store
  crc: number;
  time: number;
  date: number;
  offset: number; // local-header offset, filled while serializing
}

// ==================== Writer ====================

export class ZipWriter {
  private entries: ZipEntry[] = [];

  /** Queue a file. Path segments must not be ".." (traversal) and the
   *  path must be relative — but dots INSIDE a file name ("photo..jpg")
   *  are perfectly legal. */
  add(input: ZipEntryInput): void {
    const segments = input.path.split(/[\\/]/);
    const invalid =
      !input.path ||
      input.path.startsWith('/') ||
      segments.includes('..') ||
      segments.includes('');
    if (invalid) {
      throw new Error(`Invalid zip entry path: ${input.path}`);
    }
    const { time, date } = dosDateTime(input.modifiedAt ?? new Date());
    this.entries.push({
      path: input.path,
      raw: input.data,
      compressed: null,
      method: 0,
      crc: crc32(input.data),
      time,
      date,
      offset: 0,
    });
  }

  /** Serialize the archive. Compresses entries (best-effort DEFLATE). */
  async toBlob(): Promise<Blob> {
    const chunks: BlobPart[] = [];
    let offset = 0;

    // Local file headers + data.
    for (const entry of this.entries) {
      const deflated = await deflateRaw(entry.raw);
      entry.compressed = deflated;
      entry.method = deflated ? 8 : 0;
      entry.offset = offset;

      const nameBytes = encodeUtf8(entry.path);
      const stored = deflated ?? entry.raw;
      const header = new DataView(new ArrayBuffer(30));
      header.setUint32(0, 0x04034b50, true); // local file header signature
      header.setUint16(4, 20, true); // version needed (2.0)
      header.setUint16(6, 0x0800, true); // flags: bit 11 = UTF-8 names
      header.setUint16(8, entry.method, true);
      header.setUint16(10, entry.time, true);
      header.setUint16(12, entry.date, true);
      header.setUint32(14, entry.crc, true);
      header.setUint32(18, stored.length, true); // compressed size
      header.setUint32(22, entry.raw.length, true); // uncompressed size
      header.setUint16(26, nameBytes.length, true);
      header.setUint16(28, 0, true); // extra field length

      chunks.push(new Uint8Array(header.buffer) as unknown as BlobPart, nameBytes as BlobPart, stored as BlobPart);
      offset += 30 + nameBytes.length + stored.length;
    }

    // Central directory.
    const cdStart = offset;
    for (const entry of this.entries) {
      const nameBytes = encodeUtf8(entry.path);
      const stored = entry.compressed ?? entry.raw;
      const record = new DataView(new ArrayBuffer(46));
      record.setUint32(0, 0x02014b50, true); // central directory signature
      record.setUint16(4, 20, true); // version made by
      record.setUint16(6, 20, true); // version needed
      record.setUint16(8, 0x0800, true); // flags: UTF-8 names
      record.setUint16(10, entry.method, true);
      record.setUint16(12, entry.time, true);
      record.setUint16(14, entry.date, true);
      record.setUint32(16, entry.crc, true);
      record.setUint32(20, stored.length, true);
      record.setUint32(24, entry.raw.length, true);
      record.setUint16(28, nameBytes.length, true);
      record.setUint16(30, 0, true); // extra length
      record.setUint16(32, 0, true); // comment length
      record.setUint16(34, 0, true); // disk number start
      record.setUint16(36, 0, true); // internal attributes
      record.setUint32(38, 0, true); // external attributes
      record.setUint32(42, entry.offset, true); // local header offset

      chunks.push(new Uint8Array(record.buffer) as unknown as BlobPart, nameBytes as BlobPart);
      offset += 46 + nameBytes.length;
    }

    // End of central directory.
    const eocd = new DataView(new ArrayBuffer(22));
    eocd.setUint32(0, 0x06054b50, true);
    eocd.setUint16(4, 0, true); // this disk
    eocd.setUint16(6, 0, true); // CD start disk
    eocd.setUint16(8, this.entries.length, true);
    eocd.setUint16(10, this.entries.length, true);
    eocd.setUint32(12, offset - cdStart, true); // CD size
    eocd.setUint32(16, cdStart, true); // CD offset
    eocd.setUint16(20, 0, true); // comment length
    chunks.push(new Uint8Array(eocd.buffer) as unknown as BlobPart);

    return new Blob(chunks, { type: 'application/zip' });
  }
}

// ==================== Helpers ====================

function encodeUtf8(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

/** Encode text as UTF-8 bytes (JSON entries etc.). */
export function textToBytes(text: string): Uint8Array {
  return encodeUtf8(text);
}
