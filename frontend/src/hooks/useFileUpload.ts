/**
 * useFileUpload - Hook for managing file uploads in ZeroChat
 * Handles file selection, processing, encryption, and sending
 */

import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useRef,useState } from 'react';

import { useAuth } from '@/contexts/AuthContext';
import { useSignal } from '@/contexts/SignalContext';
import { establishedSessions } from '@/contexts/SignalContext';
import { useWebSocketContext } from '@/contexts/WebSocketContext';
import { t, tPlural } from '@/i18n';
import {
  formatBytes,
  type ProcessedFile,
  type ProcessingOptions,
  type SendMode,
} from '@/lib/media';
import type { PreKeyBundle } from '@/lib/signal/types';
import { base64ToUint8Array } from '@/lib/utils/buffer';
import { fileLogger } from '@/lib/utils/file-logger';
import { uuid } from '@/lib/utils/uuid';
import { chatService } from '@/services/chat';
import { toast } from '@/stores/toast-store';

import { processFilesForSend } from './file-upload-processing';
import {
  sendFavoritesAttachments,
  sendGroupAttachments,
  type SendPathDeps,
  sendPrivateAttachments,
} from './file-upload-send-paths';

export interface UseFileUploadOptions {
  chatId: string;
  chatType?: 'private' | 'group' | 'favorites' | undefined;
  recipientId?: string | undefined;
  onSuccess?: (() => void) | undefined;
  onError?: ((error: Error) => void) | undefined;
  onMessageSent?: ((message: {
    id: string;
    chatId: string;
    content: string;
    attachments?: {
      id: string;
      type: string;
      fileName: string;
      size: number;
      mimeType: string;
      contentHash: string;
      url?: string | undefined;
      data?: string | undefined;
    }[]
  }) => void) | undefined;
  /** Caption (подпись) для файлов - будет отправлен как текст сообщения */
  caption?: string;
}

export interface FileUploadItem {
  id: string;
  file: File;
  processedFile?: ProcessedFile | undefined;
  thumbnail?: string | undefined;
  status: 'pending' | 'processing' | 'ready' | 'uploading' | 'sent' | 'error';
  progress: number;
  error?: string | undefined;
}

export interface UseFileUploadResult {
  files: FileUploadItem[];
  addFiles: (files: File[]) => Promise<void>;
  removeFile: (index: number) => void;
  clearFiles: () => void;
  processing: boolean;
  overallProgress: number;
  sendFiles: (mode: SendMode, caption?: string) => Promise<void>;
  cancel: () => void;
  isUploading: boolean;
  generateThumbnail: (file: File) => Promise<string | undefined>;
}

// Maximum file size: 10MB
const MAX_FILE_SIZE = 10 * 1024 * 1024;

// Supported image types for thumbnails
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/bmp'];

// Supported video types
const VIDEO_TYPES = ['video/mp4', 'video/webm', 'video/quicktime', 'video/avi'];

// b64 helpers: @/lib/utils/buffer (canonical, tested)

export function useFileUpload(options: UseFileUploadOptions): UseFileUploadResult {
  const { chatId, chatType = 'private', recipientId, onSuccess, onError, onMessageSent } = options;
  const { user } = useAuth();
  const signal = useSignal();
  const ws = useWebSocketContext();
  const queryClient = useQueryClient();

  const [files, setFiles] = useState<FileUploadItem[]>([]);
  const [isUploading, setIsUploading] = useState(false);
  const abortControllerRef = useRef<AbortController | null>(null);

  // Generate thumbnail for image/video files
  const generateThumbnail = useCallback(async (file: File): Promise<string | undefined> => {
    if (IMAGE_TYPES.includes(file.type)) {
      // U3: canvas-based resize to a 160px JPEG (70% quality) instead of
      // reading the full file as base64 — avoids storing multi-MB data URLs
      // for UI previews.
      try {
        const maxSize = 160;
        const bitmap = await createImageBitmap(file);
        const scale = Math.min(maxSize / bitmap.width, maxSize / bitmap.height, 1);
        const w = Math.max(1, Math.round(bitmap.width * scale));
        const h = Math.max(1, Math.round(bitmap.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          bitmap.close();
          return undefined;
        }
        ctx.drawImage(bitmap, 0, 0, w, h);
        bitmap.close();
        return canvas.toDataURL('image/jpeg', 0.7);
      } catch (err) {
        console.error('[generateThumbnail] image resize failed:', err);
        return undefined;
      }
    }

    if (VIDEO_TYPES.includes(file.type)) {
      return new Promise((resolve) => {
        const video = document.createElement('video');
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');

        video.onloadeddata = () => {
          canvas.width = 160;
          canvas.height = 120;
          ctx?.drawImage(video, 0, 0, canvas.width, canvas.height);
          resolve(canvas.toDataURL('image/jpeg', 0.7));
        };

        video.onerror = () => resolve(undefined);
        video.src = URL.createObjectURL(file);
        video.load();
      });
    }

    return undefined;
  }, []);

  // Helper to ensure session exists with a device (copied from useChatMessages)
  const ensureSession = useCallback(async (targetUserId: string, deviceId: number): Promise<void> => {
    const sessionExists = await signal.hasSession(targetUserId, deviceId);
    if (sessionExists) return;

    const bundle = await chatService.getPreKeyBundle(targetUserId, deviceId.toString());
    const preKeyBundle: PreKeyBundle = {
      deviceId,
      registrationId: bundle.registrationId,
      identityKey: new Uint8Array(base64ToUint8Array(bundle.identityKeyPub)),
      signedPreKeyId: bundle.signedPreKey.id,
      signedPreKey: new Uint8Array(base64ToUint8Array(bundle.signedPreKey.pub)),
      signedPreKeySignature: new Uint8Array(base64ToUint8Array(bundle.signedPreKey.sig)),
      preKeyId: bundle.oneTimeEcPreKey?.id || 0,
      preKey: bundle.oneTimeEcPreKey ? new Uint8Array(base64ToUint8Array(bundle.oneTimeEcPreKey.pub)) : undefined,
      kyberPreKeyId: bundle.oneTimePqPreKey?.id || bundle.pqLastResortPreKey?.id || 0,
      kyberPreKey: bundle.oneTimePqPreKey
        ? new Uint8Array(base64ToUint8Array(bundle.oneTimePqPreKey.pub))
        : bundle.pqLastResortPreKey
          ? new Uint8Array(base64ToUint8Array(bundle.pqLastResortPreKey.pub))
          : undefined,
      kyberPreKeySignature: bundle.oneTimePqPreKey
        ? new Uint8Array(base64ToUint8Array(bundle.oneTimePqPreKey.sig))
        : bundle.pqLastResortPreKey
          ? new Uint8Array(base64ToUint8Array(bundle.pqLastResortPreKey.sig))
          : undefined,
    };

    await signal.processPreKeyBundle(targetUserId, deviceId, preKeyBundle);
    establishedSessions.add(`${targetUserId}.${deviceId}`);
  }, [signal]);

   // Add files to the queue
   const addFiles = useCallback(async (newFiles: File[]) => {
      
      // Validate files
     const validFiles = newFiles.filter((file) => {
       if (file.size > MAX_FILE_SIZE) {
         toast.error(
           t('attachments.error.tooLarge'),
           t('attachments.error.tooLargeDesc', {
             name: file.name,
             size: formatBytes(file.size),
             limit: formatBytes(MAX_FILE_SIZE),
           })
         );
         fileLogger.logError('file_validation', new Error(`File too large: ${file.name}`), {
           size: file.size,
           maxSize: MAX_FILE_SIZE,
         });
         return false;
       }
       return true;
     });

      // Create upload items
     const uploadItems: FileUploadItem[] = await Promise.all(
       validFiles.map(async (file) => {
         const startTime = Date.now();
         const thumbnail = await generateThumbnail(file);
         const thumbDuration = Date.now() - startTime;
         
         if (thumbnail) {
           fileLogger.logThumbnailGenerated(file.name, file.name, 'image', thumbDuration);
         }
         
         const item: FileUploadItem = {
           id: uuid(),
           file,
           thumbnail,
           status: 'pending',
           progress: 0,
         };
         
         fileLogger.logFileAdded(item.id, file.name, file.size);
         return item;
       })
     );

     setFiles((prev) => [...prev, ...uploadItems]);
   }, [generateThumbnail]);

   // Remove file from queue
   const removeFile = useCallback((index: number) => {
     setFiles((prev) => {
       const newFiles = [...prev];
       const removed = newFiles.splice(index, 1)[0];
       if (removed) {
         fileLogger.logFileRemoved(removed.id, removed.file.name);
         if (removed.thumbnail?.startsWith('blob:')) {
           URL.revokeObjectURL(removed.thumbnail);
         }
       }
       return newFiles;
     });
   }, []);

   // Clear all files
   const clearFiles = useCallback(() => {
     files.forEach((file) => {
       fileLogger.logFileRemoved(file.id, file.file.name);
       if (file.thumbnail?.startsWith('blob:')) {
         URL.revokeObjectURL(file.thumbnail);
       }
     });
     setFiles([]);
     setIsUploading(false);
   }, [files]);

  // Cancel upload
  const cancel = useCallback(() => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    setIsUploading(false);
    setFiles((prev) =>
      prev.map((f) => (f.status === 'uploading' ? { ...f, status: 'ready', progress: 0 } : f))
    );
  }, []);

   // Send processed files
   const sendFiles = useCallback(
     async (mode: SendMode, caption?: string) => {
       if (!user) {
         toast.error(t('common.error'), t('attachments.error.notAuthenticated'));
         return;
       }

       if (chatType !== 'group' && chatType !== 'favorites' && !recipientId) {
         toast.error(t('common.error'), t('attachments.error.noRecipient'));
         return;
       }

       if (files.length === 0) return;

      // Create abort controller for cancellation
      abortControllerRef.current = new AbortController();

       try {
         setIsUploading(true);

        // Process files first
        const processingOptions: ProcessingOptions = {
          skipCompressionIfSmall: true,
          smallFileThreshold: 100 * 1024,
        };

        const attachments = await processFilesForSend({
          files,
          mode,
          chatId,
          setFiles,
          processingOptions,
        });

        // Encrypt and send based on chat type
        const sendDeps: SendPathDeps = {
          chatId,
          recipientId,
          caption,
          mode,
          attachments,
          user,
          signal,
          ws,
          queryClient,
          onMessageSent,
          ensureSession,
        };

        if (chatType === 'group') {
          await sendGroupAttachments(sendDeps);
        } else if (chatType === 'favorites') {
          await sendFavoritesAttachments(sendDeps);
        } else {
          await sendPrivateAttachments(sendDeps);
        }

        // Mark all as sent
        setFiles((prev) =>
          prev.map((f) => (f.status === 'uploading' ? { ...f, status: 'sent', progress: 100 } : f))
        );

        toast.success(
          t('attachments.sentTitle'),
          tPlural('attachments.sentCount', attachments.length),
        );

        onSuccess?.();
        clearFiles();
      } catch (error) {
        const errorMessage = error instanceof Error
          ? error.message
          : t('attachments.error.sendFailed');
        
        fileLogger.logSendError(chatId, undefined, errorMessage, {
          chatType,
          recipientId,
          filesCount: files.length,
        });

        setFiles((prev) =>
          prev.map((f) =>
            f.status === 'uploading' ? { ...f, status: 'error', error: errorMessage } : f
          )
        );

        toast.error(t('attachments.error.sendFailedTitle'), errorMessage);
        onError?.(error instanceof Error ? error : new Error(errorMessage));
      } finally {
        setIsUploading(false);
        abortControllerRef.current = null;
      }
    },
    [
      chatId,
      chatType,
      recipientId,
      user,
      signal,
      ws,
      files,
      clearFiles,
      onSuccess,
      onError,
      onMessageSent,
      ensureSession,
      queryClient,
    ]
  );

  // Calculate overall progress
  const overallProgress =
    files.length > 0 ? Math.round(files.reduce((acc, f) => acc + f.progress, 0) / files.length) : 0;

  const processing = files.some((f) => f.status === 'processing');

  return {
    files,
    addFiles,
    removeFile,
    clearFiles,
    processing,
    overallProgress,
    sendFiles,
    cancel,
    isUploading,
    generateThumbnail,
  };
}
