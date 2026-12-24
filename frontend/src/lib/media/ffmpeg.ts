/**
 * FFmpeg.wasm loader — single shared instance for video compression.
 *
 * The core (Emscripten build of FFmpeg with libx264 + AAC) is vendored
 * into `public/ffmpeg/esm/` (~31MB wasm) so the app works fully offline
 * and no CDN is involved. The livekit-client-style module worker inside
 * `@ffmpeg/ffmpeg` dynamically imports the ESM core URL.
 *
 * Everything here is LAZY: the wasm is only downloaded when the first
 * video actually needs compression. All failures degrade gracefully —
 * callers fall back to sending the original file.
 */

import type { FFmpeg as FFmpegType } from '@ffmpeg/ffmpeg';

/** ESM core — has `export default createFFmpegCore`, loadable via dynamic import(). */
const CORE_JS_URL = `${import.meta.env.BASE_URL}ffmpeg/esm/ffmpeg-core.js`;
const CORE_WASM_URL = `${import.meta.env.BASE_URL}ffmpeg/esm/ffmpeg-core.wasm`;

/** Hard ceilings so a stuck load/encode can never hang a send forever. */
export const FFMPEG_LOAD_TIMEOUT_MS = 30_000;
export const FFMPEG_EXEC_TIMEOUT_MS = 120_000;

let instance: FFmpegType | null = null;
let loadPromise: Promise<FFmpegType> | null = null;

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`[ffmpeg] ${label} timed out after ${ms}ms`)), ms);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error) => { clearTimeout(timer); reject(error); },
    );
  });
}

/**
 * Get the shared, loaded FFmpeg instance (lazy, once per page).
 * Throws on any failure — callers must catch and fall back.
 */
export function getFFmpeg(): Promise<FFmpegType> {
  if (instance) return Promise.resolve(instance);
  if (loadPromise) return loadPromise;

  loadPromise = (async () => {
    const { FFmpeg } = await import('@ffmpeg/ffmpeg');

    const ffmpeg = new FFmpeg();
    ffmpeg.on('log', ({ message }) => {
      // Verbose emscripten/ffmpeg output — dev-only, trimmed.
      if (import.meta.env.DEV && message && !message.startsWith('[log]')) {
        console.debug('[ffmpeg]', message);
      }
    });

    await ffmpeg.load({
      coreURL: CORE_JS_URL,
      wasmURL: CORE_WASM_URL,
    });

    instance = ffmpeg;
    return ffmpeg;
  })();

  // Reset the memo on failure so a later call can retry.
  const guarded = withTimeout(loadPromise, FFMPEG_LOAD_TIMEOUT_MS, 'load');
  guarded.catch(() => { loadPromise = null; });
  return guarded;
}

/** Read a File/Blob into the FFmpeg virtual FS as Uint8Array. */
export async function fetchFileForFFmpeg(file: File | Blob): Promise<Uint8Array> {
  const { fetchFile } = await import('@ffmpeg/util');
  return fetchFile(file) as unknown as Uint8Array;
}

/** True when the wasm engine is already warm (for tests / UI hints). */
export function isFFmpegLoaded(): boolean {
  return !!instance;
}

/** Test hook — drop the shared instance. */
export function resetFFmpegForTests(): void {
  instance = null;
  loadPromise = null;
}
