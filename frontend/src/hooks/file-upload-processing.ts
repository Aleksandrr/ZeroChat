/**
 * File-send processing pipeline: pending files → compressed/converted
 * ProcessedFiles → streaming-vs-inline decision → PipelineEntry
 * attachments (with progress updates and per-file error isolation).
 * Extracted from useFileUpload.ts (RULES.md §1.11); logic verbatim.
 */

import type React from 'react';

import { t } from '@/i18n';
import {
  FileProcessingError,
  processFileForSending,
  type ProcessingOptions,
  type SendMode,
} from '@/lib/media';
import {
  type PipelineEntry,
  shouldStreamBySize,
  streamAttachmentEntry,
} from '@/lib/media/attachment-pipeline';
import { sha256Hex } from '@/lib/media/media-crypto';
import { computeWaveform } from '@/lib/media/waveform';
import { fileLogger } from '@/lib/utils/file-logger';
import { toast } from '@/stores/toast-store';

import type { FileUploadItem } from './useFileUpload';

export interface FileProcessingDeps {
  files: FileUploadItem[];
  mode: SendMode;
  chatId: string;
  setFiles: React.Dispatch<React.SetStateAction<FileUploadItem[]>>;
  processingOptions: ProcessingOptions;
}

/** Compute SHA-256 hash from base64 data. */
export async function computeSHA256(base64Data: string): Promise<string> {
  // Convert base64 to Uint8Array
  const binaryString = atob(base64Data);
  const bytes = new Uint8Array(binaryString.length);
  for (let i = 0; i < binaryString.length; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }

  // Compute SHA-256 hash
  const hashBuffer = await crypto.subtle.digest('SHA-256', bytes);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  const hashHex = hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
  return hashHex;
}

/** Process pending upload files into ready-to-encrypt attachments. */
export async function processFilesForSend({
  files,
  mode,
  chatId,
  setFiles,
  processingOptions,
}: FileProcessingDeps): Promise<PipelineEntry[]> {
// Capture pending files before state update to avoid race condition
const pendingFiles = files.filter((f) => f.status === 'pending');

if (pendingFiles.length === 0) {
  console.warn('[useFileUpload] No pending files to process');
  return [];
}

// Create local copy with processing status
const processingFiles: FileUploadItem[] = pendingFiles.map((f) => ({
  ...f,
  status: 'processing' as const,
}));

// Update state: mark pending files as processing
setFiles((prev) =>
  prev.map((f) => (f.status === 'pending' ? { ...f, status: 'processing' } : f))
);

const processedItems: FileUploadItem[] = [];

for (const item of processingFiles) {
  // item.status is guaranteed to be 'processing'

  const processingStartTime = Date.now();
  fileLogger.logProcessingStart(item.id, item.file.name, mode);

  try {
    const processed = await processFileForSending(item.file, mode, processingOptions);
    const processingDuration = Date.now() - processingStartTime;

    // Log compression or conversion
    if (processed.wasCompressed) {
      fileLogger.logCompressionApplied(
        item.id,
        item.file.name,
        item.file.size,
        processed.compressedSize,
        processingDuration
      );
    } else if (mode === 'audio' && processed.mimeType === 'audio/mpeg') {
      fileLogger.logConversionApplied(
        item.id,
        item.file.name,
        item.file.type || 'unknown',
        'audio/mpeg',
        processingDuration
      );
    }

    fileLogger.logProcessingComplete(
      item.id,
      item.file.name,
      item.file.size,
      processed.compressedSize,
      processingDuration
    );

    const updatedItem: FileUploadItem = {
      ...item,
      processedFile: processed,
      status: 'ready',
      progress: 100,
    };
    processedItems.push(updatedItem);

    setFiles((prev) =>
      prev.map((f) => (f.id === item.id ? updatedItem : f))
    );
  } catch (error) {
    fileLogger.logError('file_processing', error as Error, {
      fileId: item.id,
      fileName: item.file.name,
      mode,
    });
    const errorMessage =
      error instanceof FileProcessingError
        ? error.message
        : t('attachments.error.processingFailed');

    const errorItem: FileUploadItem = {
      ...item,
      status: 'error',
      error: errorMessage,
    };

    setFiles((prev) => prev.map((f) => (f.id === item.id ? errorItem : f)));
    toast.error(
      t('attachments.error.processingTitle'),
      t('attachments.error.fileWithError', { name: item.file.name, message: errorMessage }),
    );
  }
}

// Check if any files are ready and have valid blob

const readyFiles = processedItems.filter(
  (f) => f.status === 'ready' && f.processedFile && f.processedFile.blob.size > 0
);

if (readyFiles.length === 0) {
  const errorDetails = processedItems.map(f => ({
    id: f.id,
    name: f.file.name,
    status: f.status,
    hasProcessedFile: !!f.processedFile,
    blobSize: f.processedFile?.blob.size || 0,
    error: f.error,
  }));
  console.error('[FileUpload] No files ready for sending:', errorDetails);
  throw new Error(t('attachments.error.noFilesReady'));
}

// Update status to uploading
setFiles((prev) =>
  prev.map((f) =>
    f.status === 'ready' ? { ...f, status: 'uploading', progress: 0 } : f
  )
);

// Convert files to attachments for encryption.
//
// SECURITY (audit rec. P1-2): files above the inline threshold no
// longer go through base64-in-JSON — they are AES-GCM encrypted
// separately and streamed to POST /api/media; the message JSON
// only carries mediaId + key/iv. Small files keep the classic
// inline path. All entries keep their plaintext blob reference so
// the fan-out-aware budget check can still convert entries later.
const attachments: PipelineEntry[] = [];

for (const item of readyFiles) {
  const processedFile = item.processedFile;
  if (!processedFile) continue;

  // Validate blob size

  if (processedFile.blob.size === 0) {
    console.error(`[FileUpload] Blob size is zero for ${item.file.name}`);
    throw new Error(t('attachments.error.zeroSize', { name: item.file.name }));
  }

  // Additional validation: ensure blob size matches compressedSize
  if (processedFile.blob.size !== processedFile.compressedSize) {
    console.warn(`[FileUpload] Size mismatch for ${item.file.name}:`, {
      blobSize: processedFile.blob.size,
      compressedSize: processedFile.compressedSize,
    });
  }

  // Update progress
  setFiles((prev) =>
    prev.map((f) => (f.id === item.id ? { ...f, progress: 30 } : f))
  );

  // Determine attachment type with special handling for voice recordings
  // Voice recordings have filename starting with "voice-" (e.g. "voice-123.webm")
  const isVoiceRecording = item.file.name.startsWith('voice-');
  const attachmentType = (
    isVoiceRecording
      ? 'voice'
      : mode === 'photo'
        ? 'image'
        : mode === 'video'
          ? 'video'
          : mode === 'audio'
            ? 'audio'
            : 'file'
  ) as PipelineEntry['type'];

  // Voice recordings carry waveform peaks INSIDE the E2EE content
  // (lib/media/waveform.ts) so the recipient gets the Telegram-style
  // bars. Best-effort: decode failure → undefined → the classic
  // slider fallback on the receiving side.
  let voiceWaveform: number[] | undefined;
  if (isVoiceRecording) {
    const waveform = await computeWaveform(processedFile.blob);
    voiceWaveform = waveform?.peaks;
  }

  if (shouldStreamBySize(processedFile.compressedSize)) {
    // STREAMED path: hash the plaintext bytes, encrypt, upload.
    const contentHash = await sha256Hex(await processedFile.blob.arrayBuffer());
    const entry: PipelineEntry = {
      id: item.id,
      type: attachmentType,
      fileName: processedFile.fileName,
      size: processedFile.compressedSize,
      mimeType: processedFile.mimeType,
      contentHash,
      blob: processedFile.blob,
      waveform: voiceWaveform,
    };
    attachments.push(entry);

setFiles((prev) =>
      prev.map((f) => (f.id === item.id ? { ...f, progress: 45 } : f))
    );
    await streamAttachmentEntry(entry);
    fileLogger.logSendStart(chatId, 1, processedFile.compressedSize);
    continue;
  }

  // INLINE path (classic): read as base64 for the encrypted JSON.

  const base64Data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result as string;

      if (!result || !result.startsWith('data:')) {
        console.error(`[FileUpload] Invalid data URL for ${item.file.name}:`, result);
        reject(new Error(`Invalid data URL for file ${item.file.name}`));
        return;
      }

      // Remove data URL prefix
      const base64 = result.split(',')[1];

      if (base64 && base64.length > 0) {
        resolve(base64);
      } else {
        console.error(`[FileUpload] Failed to extract base64 data from ${item.file.name}`);
        reject(new Error(`Failed to extract base64 data from file ${item.file.name}`));
      }
    };
    reader.onerror = (e) => {
      console.error(`[FileUpload] FileReader error for ${item.file.name}:`, e);
      reject(new Error(`FileReader error for ${item.file.name}: ${e}`));
    };
    reader.readAsDataURL(processedFile.blob);
  });

  // Compute SHA-256 content hash for deduplication
  const contentHash = await computeSHA256(base64Data);

  attachments.push({
    id: item.id,
    type: attachmentType,
    data: base64Data,
    fileName: processedFile.fileName,
    size: processedFile.compressedSize,
    mimeType: processedFile.mimeType,
    contentHash, // SHA-256 hash for deduplication
    blob: processedFile.blob, // kept for fan-out budget conversion
    waveform: voiceWaveform, // voice peaks — E2EE content only
  });

  // Update progress
  setFiles((prev) =>
    prev.map((f) => (f.id === item.id ? { ...f, progress: 60 } : f))
  );
}
  return attachments;
}
