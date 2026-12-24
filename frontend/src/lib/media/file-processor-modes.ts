/**
 * Per-mode file processing pipelines (photo / video / audio / raw file).
 * Decomposed from lib/media/file-processor.ts (RULES.md §1.11).
 */

import {
  compressImageForPhoto,
  compressVideoForSending,
  convertAudioToMp3,
  DEFAULT_AUDIO_COMPRESSION_OPTIONS,
  DEFAULT_PHOTO_COMPRESSION_OPTIONS,
  DEFAULT_VIDEO_COMPRESSION_OPTIONS,
  getImageDimensions,
  getVideoMetadata,
  videoNeedsCompression,
} from './compression';
import {
  FileProcessingError,
  isVoiceRecording,
  type ProcessedFile,
  type ProcessingOptions,
  updateFileName,
} from './file-processor-types';

/**
 * Process image file for photo mode
 */
export async function processImageFile(
  file: File,
  options: ProcessingOptions
): Promise<ProcessedFile> {
  const originalSize = file.size;
  const imageOptions = { ...DEFAULT_PHOTO_COMPRESSION_OPTIONS, ...options.imageOptions };

  // Get original dimensions
  let dimensions: { width: number; height: number } | undefined;
  try {
    dimensions = await getImageDimensions(file);
  } catch {
    // Ignore dimension errors
  }

  // Skip compression for small images if enabled
  if (
    options.skipCompressionIfSmall !== false &&
    file.size < (options.smallFileThreshold ?? 100 * 1024)
  ) {
    const needsResize = dimensions
      ? dimensions.width > imageOptions.maxWidthOrHeight ||
        dimensions.height > imageOptions.maxWidthOrHeight
      : false;

    if (!needsResize) {
      return {
        blob: file,
        fileName: file.name,
        mimeType: file.type || 'image/jpeg',
        originalSize,
        compressedSize: originalSize,
        wasCompressed: false,
        dimensions,
        compressionRatio: 1,
      };
    }
  }

  // Compress image
  try {
    const compressedBlob = await compressImageForPhoto(file, imageOptions);
    const wasCompressed = compressedBlob.size < originalSize;

    return {
      blob: compressedBlob,
      fileName: updateFileName(file.name, imageOptions.fileType),
      mimeType: imageOptions.fileType,
      originalSize,
      compressedSize: compressedBlob.size,
      wasCompressed,
      dimensions: wasCompressed
        ? {
            width: Math.min(dimensions?.width ?? imageOptions.maxWidthOrHeight, imageOptions.maxWidthOrHeight),
            height: Math.min(dimensions?.height ?? imageOptions.maxWidthOrHeight, imageOptions.maxWidthOrHeight),
          }
        : dimensions,
      compressionRatio: originalSize > 0 ? compressedBlob.size / originalSize : 1,
    };
  } catch (error) {
    console.error('Image compression failed:', error);
    throw new FileProcessingError(
      'Failed to compress image',
      'COMPRESSION_FAILED'
    );
  }
}

/**
 * Process video file
 */
export async function processVideoFile(
  file: File,
  options: ProcessingOptions
): Promise<ProcessedFile> {
  const originalSize = file.size;

  // Get video metadata
  let metadata: { width: number; height: number; duration: number } | undefined;
  try {
    metadata = await getVideoMetadata(file);
  } catch {
    // Ignore metadata errors — the compression gate falls back to
    // size/type signals alone (see videoNeedsCompression).
  }

  const videoOptions = { ...DEFAULT_VIDEO_COMPRESSION_OPTIONS, ...options.videoOptions };

  // Compression gate: the FFmpeg.wasm path is heavy (a ~32 MB wasm core
  // download on first use). Only spin it up when the file actually needs
  // it — oversized resolution, a codec iOS cannot play (VP8/VP9 webm),
  // or a size past the container's cap. Everything else passes through
  // untouched (media-fixes contract).
  if (!videoNeedsCompression(file, metadata, videoOptions)) {
    return {
      blob: file,
      fileName: file.name,
      mimeType: file.type || videoOptions.targetFormat,
      originalSize,
      compressedSize: originalSize,
      wasCompressed: false,
      dimensions: metadata ? { width: metadata.width, height: metadata.height } : undefined,
      duration: metadata?.duration,
      compressionRatio: 1,
    };
  }

  try {
    const processedBlob = await compressVideoForSending(file, videoOptions);
    const wasCompressed = processedBlob.size < originalSize;

    return {
      blob: processedBlob,
      fileName: file.name,
      mimeType: file.type || videoOptions.targetFormat,
      originalSize,
      compressedSize: processedBlob.size,
      wasCompressed,
      dimensions: metadata ? { width: metadata.width, height: metadata.height } : undefined,
      duration: metadata?.duration,
      compressionRatio: originalSize > 0 ? processedBlob.size / originalSize : 1,
    };
  } catch (error) {
    console.error('Video processing failed:', error);
    // Return original file on error
    return {
      blob: file,
      fileName: file.name,
      mimeType: file.type || videoOptions.targetFormat,
      originalSize,
      compressedSize: originalSize,
      wasCompressed: false,
      dimensions: metadata ? { width: metadata.width, height: metadata.height } : undefined,
      duration: metadata?.duration,
      compressionRatio: 1,
    };
  }
}

/**
 * Process audio file
 */
export async function processAudioFile(
  file: File,
  options: ProcessingOptions
): Promise<ProcessedFile> {
  const originalSize = file.size;
  const audioOptions = { ...DEFAULT_AUDIO_COMPRESSION_OPTIONS, ...options.audioOptions };

  // Voice recordings captured in-app are already Opus in WebM — the most
  // compact broadly-playable shape we can produce. Re-encoding to MP3
  // would only bloat them (MP3 is 2-3x the size of Opus at equal quality),
  // so they pass through untouched (media-fixes contract: no MP3 for
  // voice-). The waveform is computed separately (lib/media/waveform.ts).
  if (isVoiceRecording(file)) {
    return {
      blob: file,
      fileName: file.name,
      mimeType: file.type || 'audio/webm',
      originalSize,
      compressedSize: originalSize,
      wasCompressed: false,
      compressionRatio: 1,
    };
  }

  // Skip if already MP3 and small enough
  if (
    (file.type === 'audio/mpeg' || file.name.endsWith('.mp3')) &&
    options.skipCompressionIfSmall !== false &&
    file.size < (options.smallFileThreshold ?? 100 * 1024)
  ) {
    return {
      blob: file,
      fileName: file.name,
      mimeType: 'audio/mpeg',
      originalSize,
      compressedSize: originalSize,
      wasCompressed: false,
      compressionRatio: 1,
    };
  }

  // Convert to MP3
  try {
    const convertedBlob = await convertAudioToMp3(file, audioOptions);
    const wasCompressed = convertedBlob.size < originalSize || file.type !== 'audio/mpeg';

    return {
      blob: convertedBlob,
      fileName: updateFileName(file.name, 'audio/mpeg'),
      mimeType: 'audio/mpeg',
      originalSize,
      compressedSize: convertedBlob.size,
      wasCompressed,
      compressionRatio: originalSize > 0 ? convertedBlob.size / originalSize : 1,
    };
  } catch (error) {
    console.error('Audio conversion failed:', error);
    // Return original file on error
    return {
      blob: file,
      fileName: file.name,
      mimeType: file.type || 'audio/mpeg',
      originalSize,
      compressedSize: originalSize,
      wasCompressed: false,
      compressionRatio: 1,
    };
  }
}

/**
 * Process file without compression
 */
export function processAsFile(file: File): ProcessedFile {
  return {
    blob: file,
    fileName: file.name,
    mimeType: file.type || 'application/octet-stream',
    originalSize: file.size,
    compressedSize: file.size,
    wasCompressed: false,
    compressionRatio: 1,
  };
}
