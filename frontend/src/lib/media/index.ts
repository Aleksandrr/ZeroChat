/**
 * Media processing library for ZeroChat-TS
 * Provides image compression, audio conversion, and video processing
 */

// Compression utilities
export {
  type AudioCompressionOptions,
  compressImageFallback,
  // Main functions
  compressImageForPhoto,
  compressVideoForSending,
  convertAudioToMp3,
  DEFAULT_AUDIO_COMPRESSION_OPTIONS,
  // Default options
  DEFAULT_PHOTO_COMPRESSION_OPTIONS,
  DEFAULT_VIDEO_COMPRESSION_OPTIONS,
  detectMediaType,
  formatBytes,
  getImageDimensions,
  getVideoMetadata,
  // Types
  type ImageCompressionOptions,
  type VideoCompressionOptions,
  videoNeedsCompression,
} from './compression';

// File processor
export {
  canProcessFile,
  FileProcessingError,
  getProcessingSummary,
  isVideoNoteRecording,
  isVoiceRecording,
  type ProcessedFile,
  // Main functions
  processFileForSending,
  processFilesForSending,
  type ProcessingOptions,
  // Types
  type SendMode,
  VIDEO_NOTE_RECORDING_PREFIX,
  VOICE_RECORDING_PREFIX,
} from './file-processor';

// Waveform extraction for voice messages (E2EE peaks)
export {
  computeWaveform,
  resetWaveformContextForTests,
  type WaveformResult,
} from './waveform';

// Stage 5.3.4: Crypto utilities for deduplication
export {
  generateAttachmentId,
  hashFileContent,
  hashMultipleParts,
  quickHash,
} from './crypto';
