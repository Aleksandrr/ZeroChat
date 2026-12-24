/**
 * File processor types, recording-prefix markers, errors and filename
 * helpers. Decomposed from lib/media/file-processor.ts (RULES.md §1.11).
 */

import {
  type AudioCompressionOptions,
  formatBytes,
  type ImageCompressionOptions,
  type VideoCompressionOptions,
} from './compression';

/**
 * Filename prefix marking an in-app voice recording (Opus in WebM).
 * The dash is significant: "voiceover.txt" is NOT a recording.
 */
export const VOICE_RECORDING_PREFIX = 'voice-';

/**
 * Filename prefix marking a round video note («кружок»), Telegram-style.
 * Single wire standard (review #27 F-D, accepted): descendants render
 * attachments whose fileName starts with this prefix as a round bubble.
 */
export const VIDEO_NOTE_RECORDING_PREFIX = 'videonote-';

/** True for in-app voice recordings — they pass through untouched. */
export function isVoiceRecording(file: File): boolean {
  return file.name.startsWith(VOICE_RECORDING_PREFIX);
}

/** True for round video notes («кружки») — rendered as round bubbles. */
export function isVideoNoteRecording(file: File): boolean {
  return file.name.startsWith(VIDEO_NOTE_RECORDING_PREFIX);
}

/**
 * Send mode for file processing
 */
export type SendMode = 'photo' | 'video' | 'audio' | 'file';

/**
 * Result of file processing
 */
export interface ProcessedFile {
  /** Processed blob */
  blob: Blob;
  /** Original file name (may be modified for extension) */
  fileName: string;
  /** MIME type of processed file */
  mimeType: string;
  /** Original file size in bytes */
  originalSize: number;
  /** Compressed file size in bytes */
  compressedSize: number;
  /** Whether compression was applied */
  wasCompressed: boolean;
  /** Image/video dimensions (if applicable) */
  dimensions?: { width: number; height: number } | undefined;
  /** Media duration in seconds (if applicable) */
  duration?: number | undefined;
  /** Compression ratio (0-1) */
  compressionRatio?: number | undefined;
}

/**
 * Processing options
 */
export interface ProcessingOptions {
  /** Override detected send mode */
  mode?: SendMode;
  /** Custom image compression options */
  imageOptions?: Partial<ImageCompressionOptions>;
  /** Custom video compression options */
  videoOptions?: Partial<VideoCompressionOptions>;
  /** Custom audio compression options */
  audioOptions?: Partial<AudioCompressionOptions>;
  /** Maximum file size in bytes (default: 50MB) */
  maxFileSize?: number;
  /** Whether to skip compression for small files */
  skipCompressionIfSmall?: boolean;
  /** Threshold for small files in bytes (default: 100KB) */
  smallFileThreshold?: number;
}

/**
 * Processing error types
 */
export class FileProcessingError extends Error {
  constructor(
    message: string,
    public readonly code: 'SIZE_EXCEEDED' | 'INVALID_TYPE' | 'COMPRESSION_FAILED' | 'UNKNOWN'
  ) {
    super(message);
    this.name = 'FileProcessingError';
  }
}

/**
 * Get appropriate file extension for MIME type
 */
export function getExtensionForMimeType(mimeType: string, originalName: string): string {
  const mimeToExt: Record<string, string> = {
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/gif': 'gif',
    'image/webp': 'webp',
    'video/mp4': 'mp4',
    'video/webm': 'webm',
    'audio/mpeg': 'mp3',
    'audio/wav': 'wav',
    'audio/ogg': 'ogg',
    'audio/aac': 'aac',
  };

  const ext = mimeToExt[mimeType];
  if (ext) {
    return ext;
  }

  // Fallback to original extension
  const originalExt = originalName.split('.').pop();
  return originalExt || 'bin';
}

/**
 * Update file name with new extension
 */
export function updateFileName(originalName: string, newMimeType: string): string {
  const baseName = originalName.replace(/\.[^/.]+$/, '');
  const newExt = getExtensionForMimeType(newMimeType, originalName);
  return `${baseName}.${newExt}`;
}

/**
 * Validate file before processing
 */
export function validateFile(file: File, maxSize: number): void {
  if (file.size > maxSize) {
    throw new FileProcessingError(
      `File size ${formatBytes(file.size)} exceeds maximum allowed size ${formatBytes(maxSize)}`,
      'SIZE_EXCEEDED'
    );
  }
}
