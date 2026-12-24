#!/usr/bin/env node
/**
 * Fetches the vendored ffmpeg.wasm core (Emscripten build of FFmpeg with
 * libx264 + AAC) from the npm registry CDN into `public/ffmpeg/esm/`.
 *
 * Why a fetch step: the core is ~31 MB of third-party binary — too big to
 * keep in git (see docs/project/adr/0002-prune-binary-blobs.md — "light
 * .git", binaries stay out of history). The runtime stays fully offline:
 * the file is downloaded ONCE here (install/build time) and afterwards is
 * served from our own origin exactly like the old vendored copy — no CDN
 * and no network access at runtime (see src/lib/media/ffmpeg.ts).
 *
 * Pinned and checksummed: the version and sha256 below must match exactly;
 * any mismatch aborts the fetch. Idempotent: an existing file with the
 * right hash is kept as-is (offline-friendly re-runs).
 *
 * Usage:  node scripts/fetch-ffmpeg-core.mjs    (or `npm run prepare:assets`)
 */
import { createHash } from 'node:crypto';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Pinned to the @ffmpeg/core line matching @ffmpeg/ffmpeg 0.13.x
 *  (hashes below verified against the npm registry tarball). */
const CORE_VERSION = '0.13.0';

const FILES = [
  {
    name: 'ffmpeg-core.js',
    sha256: '3768cf6956aed622263e073851e8fbda70fc18edf6b4daa66d04ae55ed262b5f',
  },
  {
    name: 'ffmpeg-core.wasm',
    sha256: '835a6df221f059011db44c2d3a77bdfc3028518e505e9deb05c380ccc6fd5996',
  },
];

/** CDN mirrors, tried in order. */
const MIRRORS = [
  (file) => `https://unpkg.com/@ffmpeg/core@${CORE_VERSION}/dist/esm/${file}`,
  (file) => `https://cdn.jsdelivr.net/npm/@ffmpeg/core@${CORE_VERSION}/dist/esm/${file}`,
];

const OUT_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  'public',
  'ffmpeg',
  'esm',
);

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

async function fetchWithMirrors(file) {
  let lastError = null;
  for (const url of MIRRORS.map((m) => m(file))) {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    } catch (err) {
      lastError = new Error(`${url}: ${err.message}`);
    }
  }
  throw lastError;
}

async function main() {
  await mkdir(OUT_DIR, { recursive: true });

  for (const { name, sha256: expected } of FILES) {
    const outPath = join(OUT_DIR, name);

    // Idempotent: keep an existing, checksum-valid copy.
    try {
      const existing = await readFile(outPath);
      if (sha256(existing) === expected) {
        console.log(`[fetch-ffmpeg-core] ${name}: already present, checksum OK`);
        continue;
      }
      console.warn(`[fetch-ffmpeg-core] ${name}: present but checksum mismatch — re-fetching`);
    } catch {
      /* not present yet */
    }

    console.log(`[fetch-ffmpeg-core] ${name}: downloading @ffmpeg/core@${CORE_VERSION} …`);
    const buf = await fetchWithMirrors(name);
    const actual = sha256(buf);
    if (actual !== expected) {
      throw new Error(
        `${name}: sha256 mismatch after download\n  expected ${expected}\n  actual   ${actual}`,
      );
    }
    await writeFile(outPath, buf);
    console.log(`[fetch-ffmpeg-core] ${name}: OK (${buf.length} bytes)`);
  }
  console.log('[fetch-ffmpeg-core] done.');
}

main().catch((err) => {
  console.error(`[fetch-ffmpeg-core] FAILED: ${err.message}`);
  process.exit(1);
});
