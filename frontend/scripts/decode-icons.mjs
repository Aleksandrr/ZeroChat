#!/usr/bin/env node
/**
 * Decodes first-party binary assets from their base64 sidecar files in
 * `scripts/assets/` into their real locations:
 *
 *   scripts/assets/icon-192.png.b64          -> public/icons/icon-192.png
 *   scripts/assets/icon-512.png.b64          -> public/icons/icon-512.png
 *   scripts/assets/icon-512-maskable.png.b64 -> public/icons/icon-512-maskable.png
 *   scripts/assets/favicon.ico.b64           -> favicon.ico
 *
 * Why sidecars: these are exact-byte image assets (PWA manifest icons +
 * the web-notification favicon referenced by
 * src/services/notifications/notifications.ts), but this repository
 * travels through text-only channels where raw binary blobs cannot
 * survive byte-for-byte. They are committed base64-encoded and
 * materialised on disk by this script.
 *
 * Idempotent, zero dependencies, verifies the decoded magic headers.
 * Run via `npm run prepare:assets` (also wired into CI and the Docker
 * build alongside scripts/fetch-ffmpeg-core.mjs).
 *
 * Usage: node scripts/decode-icons.mjs
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const FRONTEND_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ASSETS_DIR = join(FRONTEND_ROOT, 'scripts', 'assets');

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const ASSETS = [
  { b64: 'icon-192.png.b64', out: join(FRONTEND_ROOT, 'public', 'icons', 'icon-192.png'), magic: PNG_MAGIC, kind: 'PNG' },
  { b64: 'icon-512.png.b64', out: join(FRONTEND_ROOT, 'public', 'icons', 'icon-512.png'), magic: PNG_MAGIC, kind: 'PNG' },
  { b64: 'icon-512-maskable.png.b64', out: join(FRONTEND_ROOT, 'public', 'icons', 'icon-512-maskable.png'), magic: PNG_MAGIC, kind: 'PNG' },
  // NOTE: this file is a PNG renamed to .ico (browsers accept that) —
  // hence the PNG magic despite the .ico name.
  { b64: 'favicon.ico.b64', out: join(FRONTEND_ROOT, 'favicon.ico'), magic: PNG_MAGIC, kind: 'PNG' },
];

async function main() {
  for (const { b64, out, magic, kind } of ASSETS) {
    const b64Text = (await readFile(join(ASSETS_DIR, b64), 'utf8')).trim();
    const data = Buffer.from(b64Text, 'base64');

    if (data.length < magic.length || !data.subarray(0, magic.length).equals(magic)) {
      throw new Error(`${b64}: decoded data is not a valid ${kind} file (bad base64?)`);
    }

    // Target dirs may not exist in a fresh checkout (e.g. public/icons/ —
    // its only former content, the PNGs, is gitignored now).
    await mkdir(dirname(out), { recursive: true });
    await writeFile(out, data);
    console.log(`[decode-icons] ${out.replace(FRONTEND_ROOT + '/', '')}: OK (${data.length} bytes)`);
  }
  console.log('[decode-icons] done.');
}

main().catch((err) => {
  console.error(`[decode-icons] FAILED: ${err.message}`);
  process.exit(1);
});
