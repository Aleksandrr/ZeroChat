/**
 * File processor for ZeroChat-TS — mode dispatch + public API.
 *
 * Decomposed (RULES.md §1.11) from the single 570-line file-processor.ts:
 * types/markers/errors live in file-processor-types.ts, per-mode
 * pipelines in file-processor-modes.ts. This module preserves the stable
 * import surface (`@/lib/media/file-processor` / `./file-processor`).
 */

import { detectMediaType, formatBytes } from './compression';
import {
  processAsFile,
  processAudioFile,
  processImageFile,
  processVideoFile,
} from './file-processor-modes';
import {
  FileProcessingError,
  type ProcessedFile,
  type ProcessingOptions,
  type SendMode,
  validateFile,
} from './file-processor-types';

// Re-export the public type/marker surface (import compatibility).
export {
  FileProcessingError,
  getExtensionForMimeType,
  isVideoNoteRecording,
  isVoiceRecording,
  type ProcessedFile,
  type ProcessingOptions,
  type SendMode,
  updateFileName,
  validateFile,
  VIDEO_NOTE_RECORDING_PREFIX,
  VOICE_RECORDING_PREFIX,
} from './file-processor-types';

/**
 * Main file processing function
 * Processes file based on send mode or auto-detects type
 *
 * @param file - File to process
 * @param mode - Send mode (auto-detected if not provided)
 * @param options - Processing options
 * @returns Processed file information
 *
 * @example
 * ```typescript
 * // Process as photo (compresses image)
 * const processed = await processFileForSending(imageFile, 'photo');
 *
 * // Auto-detect type
 * const processed = await processFileForSending(file);
 *
 * // With options
 * const processed = await processFileForSending(file, 'photo', {
 *   imageOptions: { maxWidthOrHeight: 2048, initialQuality: 0.9 }
 * });
 * ```
 */
export async function processFileForSending(
  file: File,
  mode?: SendMode,
  options: ProcessingOptions = {}
): Promise<ProcessedFile> {
  // Validate file
  const maxSize = options.maxFileSize ?? 50 * 1024 * 1024; // 50MB default
  validateFile(file, maxSize);

  // Detect or use provided mode
  const sendMode = mode ?? (() => {
    const mediaType = detectMediaType(file);
    switch (mediaType) {
      case 'image':
        return 'photo';
      case 'video':
        return 'video';
      case 'audio':
        return 'audio';
      default:
        return 'file';
    }
  })();

  // Process based on mode
  switch (sendMode) {
    case 'photo':
      if (detectMediaType(file) !== 'image') {
        throw new FileProcessingError(
          'File is not an image but photo mode was specified',
          'INVALID_TYPE'
        );
      }
      return processImageFile(file, options);

    case 'video':
      if (detectMediaType(file) !== 'video') {
        throw new FileProcessingError(
          'File is not a video but video mode was specified',
          'INVALID_TYPE'
        );
      }
      return processVideoFile(file, options);

    case 'audio':
      if (detectMediaType(file) !== 'audio') {
        throw new FileProcessingError(
          'File is not audio but audio mode was specified',
          'INVALID_TYPE'
        );
      }
      return processAudioFile(file, options);

    case 'file':
    default:
      return processAsFile(file);
  }
}

/**
 * Batch process multiple files
 *
 * @param files - Array of files to process
 * @param mode - Send mode (applied to all files)
 * @param options - Processing options
 * @returns Array of processed files
 */
export async function processFilesForSending(
  files: File[],
  mode?: SendMode,
  options: ProcessingOptions = {}
): Promise<ProcessedFile[]> {
  const results: ProcessedFile[] = [];
  const errors: { file: string; error: Error }[] = [];

  for (const file of files) {
    try {
      const processed = await processFileForSending(file, mode, options);
      results.push(processed);
    } catch (error) {
      console.error(`Failed to process file ${file.name}:`, error);
      errors.push({ file: file.name, error: error as Error });
    }
  }

  if (errors.length > 0) {
    console.warn(`Failed to process ${errors.length} files:`, errors);
  }

  return results;
}

/**
 * Check if file can be processed
 *
 * @param file - File to check
 * @param mode - Optional send mode to validate against
 * @returns Validation result
 */
export function canProcessFile(
  file: File,
  mode?: SendMode
): { valid: boolean; reason?: string } {
  // Check file size (50MB max)
  const maxSize = 50 * 1024 * 1024;
  if (file.size > maxSize) {
    return {
      valid: false,
      reason: `File too large: ${formatBytes(file.size)} (max ${formatBytes(maxSize)})`,
    };
  }

  // If mode is specified, validate file type matches
  if (mode) {
    const mediaType = detectMediaType(file);
    const typeMap: Record<SendMode, 'image' | 'video' | 'audio' | 'file'> = {
      photo: 'image',
      video: 'video',
      audio: 'audio',
      file: 'file',
    };

    if (mode !== 'file' && mediaType !== typeMap[mode]) {
      return {
        valid: false,
        reason: `File type ${mediaType} does not match send mode ${mode}`,
      };
    }
  }

  return { valid: true };
}

/**
 * Get processing summary for UI display
 *
 * @param processed - Processed file
 * @returns Human-readable summary
 */
export function getProcessingSummary(processed: ProcessedFile): string {
  const parts: string[] = [];

  if (processed.wasCompressed) {
    const savings = ((1 - processed.compressionRatio!) * 100).toFixed(1);
    parts.push(`Compressed: ${savings}% smaller`);
    parts.push(`${formatBytes(processed.originalSize)} → ${formatBytes(processed.compressedSize)}`);
  } else {
    parts.push(`No compression: ${formatBytes(processed.originalSize)}`);
  }

  if (processed.dimensions) {
    parts.push(`${processed.dimensions.width}x${processed.dimensions.height}`);
  }

  if (processed.duration) {
    const minutes = Math.floor(processed.duration / 60);
    const seconds = Math.floor(processed.duration % 60);
    parts.push(`${minutes}:${seconds.toString().padStart(2, '0')}`);
  }

  return parts.join(' | ');
}
