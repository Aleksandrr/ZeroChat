/**
 * Video compression — FFmpeg.wasm transcode path gated by
 * videoNeedsCompression. Decomposed from lib/media/compression.ts
 * (RULES.md §1.11).
 */

import { fetchFileForFFmpeg, FFMPEG_EXEC_TIMEOUT_MS, getFFmpeg } from './ffmpeg';

/**
 * Video compression options
 */
export interface VideoCompressionOptions {
  maxWidth: number;
  maxHeight: number;
  videoBitrate: number; // in kbps
  audioBitrate: number; // in kbps
  targetFormat: string;
}

/**
 * Default compression options for videos
 */
export const DEFAULT_VIDEO_COMPRESSION_OPTIONS: VideoCompressionOptions = {
  maxWidth: 1280, // 720p
  maxHeight: 720,
  videoBitrate: 2000, // 2 Mbps
  audioBitrate: 128, // 128 kbps
  targetFormat: 'video/mp4',
};

/**
 * WebM floor: below this size the wasm load isn't worth it. Above it the
 * file transcodes because iOS Safari cannot play VP8/VP9 (media-fixes
 * contract: webm > 0.5 MB → транскод).
 */
const WEBM_TRANSCODE_FLOOR_BYTES = 512 * 1024; // 0.5 MB

/**
 * MP4 (and every other already-widely-playable container) passthrough
 * cap: within the resolution caps and under this size, the file is sent
 * untouched — no wasm load, no re-encode generation loss.
 */
const VIDEO_PASSTHROUGH_CAP_BYTES = 8 * 1024 * 1024; // 8 MB

/**
 * Decide whether a video needs the (heavy) FFmpeg.wasm transcode path
 * before it is sent (media-fixes contract — the executable spec):
 *
 *   - oversized resolution  → always transcode (even mp4)
 *   - webm above the floor  → transcode (iOS cannot play VP8/VP9)
 *   - mp4 within caps       → passthrough
 *   - other containers      → transcode past the size cap alone
 *   - no metadata available → decide by size/type signals only
 *
 * @param file     size/type (and optionally name) of the video
 * @param metadata width/height when the browser could read them,
 *                 null/undefined when it could not
 * @param options  compression options (resolution caps)
 */
export function videoNeedsCompression(
  file: { size: number; type: string; name?: string },
  metadata: { width: number; height: number } | null | undefined,
  options: Partial<VideoCompressionOptions> = {}
): boolean {
  const opts = { ...DEFAULT_VIDEO_COMPRESSION_OPTIONS, ...options };

  // Resolution gate: always transcode oversized frames, even mp4.
  if (metadata && (metadata.width > opts.maxWidth || metadata.height > opts.maxHeight)) {
    return true;
  }

  const type = (file.type || '').toLowerCase();
  const name = (file.name || '').toLowerCase();

  if (type === 'video/webm' || name.endsWith('.webm')) {
    // iOS Safari cannot play VP8/VP9 — every non-tiny webm transcodes.
    return file.size > WEBM_TRANSCODE_FLOOR_BYTES;
  }

  if (type === 'video/mp4' || name.endsWith('.mp4')) {
    // H.264/AAC mp4 plays everywhere — only size can disqualify it.
    return file.size > VIDEO_PASSTHROUGH_CAP_BYTES;
  }

  // mov/avi/mkv/… — transcode past the generic cap by size alone.
  return file.size > VIDEO_PASSTHROUGH_CAP_BYTES;
}

/**
 * Get video dimensions and duration
 */
export function getVideoMetadata(file: File): Promise<{ width: number; height: number; duration: number }> {
  return new Promise((resolve, reject) => {
    const video = document.createElement('video');
    video.preload = 'metadata';

    video.onloadedmetadata = () => {
      URL.revokeObjectURL(video.src);
      resolve({
        width: video.videoWidth,
        height: video.videoHeight,
        duration: video.duration,
      });
    };

    video.onerror = () => {
      URL.revokeObjectURL(video.src);
      reject(new Error('Failed to load video metadata'));
    };

    video.src = URL.createObjectURL(file);
  });
}

/**
 * Video compression using FFmpeg.wasm (vendored core in public/ffmpeg/esm).
 *
 * Called only after the videoNeedsCompression gate — loading the ~32 MB
 * wasm core for a file that would pass through anyway is pure waste.
 * All failures degrade gracefully: the caller receives the ORIGINAL file
 * so the message still goes out (offline guarantee, review #27 F-F).
 */
export async function compressVideoForSending(
  file: File,
  options: Partial<VideoCompressionOptions> = {}
): Promise<Blob> {
  const opts = { ...DEFAULT_VIDEO_COMPRESSION_OPTIONS, ...options };

  try {
    const ffmpeg = await getFFmpeg();

    const ext = file.name.match(/\.[^.]+$/)?.[0] ?? '';
    const inputName = `input${ext || '.bin'}`;
    const outputName = 'output.mp4';

    await ffmpeg.writeFile(inputName, await fetchFileForFFmpeg(file));

    // Hard ceiling so a stuck encode can never hang a send forever
    // (mirrors the load timeout in lib/media/ffmpeg.ts).
    await Promise.race([
      ffmpeg.exec([
        '-i', inputName,
        '-vf', `scale=${opts.maxWidth}:${opts.maxHeight}:force_original_aspect_ratio=decrease`,
        '-c:v', 'libx264',
        '-preset', 'fast',
        '-b:v', `${opts.videoBitrate}k`,
        '-c:a', 'aac',
        '-b:a', `${opts.audioBitrate}k`,
        '-movflags', '+faststart',
        outputName,
      ]),
      new Promise<never>((_, reject) => {
        setTimeout(
          () => reject(new Error(`[ffmpeg] exec timed out after ${FFMPEG_EXEC_TIMEOUT_MS}ms`)),
          FFMPEG_EXEC_TIMEOUT_MS,
        );
      }),
    ]);

    const data = await ffmpeg.readFile(outputName);
    // Copy out of the wasm heap before deleting the virtual files.
    const bytes = data instanceof Uint8Array ? new Uint8Array(data) : new TextEncoder().encode(String(data));
    try {
      await ffmpeg.deleteFile(inputName);
      await ffmpeg.deleteFile(outputName);
    } catch {
      // Virtual FS cleanup is best-effort.
    }

    const blob = new Blob([bytes], { type: 'video/mp4' });
    // Prefer the transcode only when it actually helps.
    return blob.size < file.size ? blob : file;
  } catch (error) {
    console.warn('FFmpeg video compression failed — sending the original:', error);
    return file;
  }
}
