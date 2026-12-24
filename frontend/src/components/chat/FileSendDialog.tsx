/**
 * FileSendDialog - Dialog for selecting and sending files
 * Supports drag & drop, file preview, mode selection, and progress tracking
 * Uses Sheet on mobile for better fullscreen experience
 */

import type {
  File} from 'lucide-react';
import {
  AlertCircle,
  Loader2,
  Send,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Progress } from '@/components/ui/progress';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { useIsMobile } from '@/hooks/use-mobile';
import { useFileUpload } from '@/hooks/useFileUpload';
import { t } from '@/i18n';
import type { SendMode } from '@/lib/media';
import { cn } from '@/lib/utils';
import { fileLogger } from '@/lib/utils/file-logger';
import { toast } from '@/stores/toast-store';

import { getModeDescription, getModeTitle, SEND_MODES } from './file-send-modes';
import { FileSendPreviewStep } from './FileSendPreviewStep';
import { FileSendSelectStep } from './FileSendSelectStep';
import { useUpdateChatLastMessage } from './use-update-chat-last-message';

interface FileSendDialogProps {
  chatId: string;
  chatType?: 'private' | 'group' | 'favorites' | undefined;
  recipientId?: string | undefined;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSuccess?: (() => void) | undefined;
  /** Ограничить доступные режимы отправки. Если не указано - все режимы */
  allowedModes?: SendMode[] | undefined;
  /** Начальные файлы для загрузки (например, из drag & drop) */
  initialFiles?: File[] | undefined;
  /** Начальный режим отправки (если задан, используется вместо первого из allowedModes) */
  initialMode?: SendMode;
  /** Caption (подпись) для файла - будет отправлен как текст сообщения */
  caption?: string;
  /** Callback для обновления caption в родительском компоненте */
  onCaptionChange?: (caption: string) => void;
}

type DialogStep = 'select' | 'preview' | 'sending';

// Mode configuration

export function FileSendDialog({
  chatId,
  chatType,
  recipientId,
  open,
  onOpenChange,
  onSuccess,
  allowedModes,
  initialFiles,
  initialMode,
  caption: initialCaption,
  onCaptionChange,
}: FileSendDialogProps) {
  const [step, setStep] = useState<DialogStep>('select');
  const [selectedMode, setSelectedMode] = useState<SendMode>(initialMode || 'file');
  const [isDragging, setIsDragging] = useState(false);
  const [caption, setCaption] = useState(initialCaption || '');
  const [, setModeConfirmed] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const isMobile = useIsMobile();
  const updateChatLastMessage = useUpdateChatLastMessage();

  const {
    files,
    addFiles,
    removeFile,
    clearFiles,
    processing,
    overallProgress,
    sendFiles,
    cancel,
    isUploading,
  } = useFileUpload({
    chatId,
    chatType,
    recipientId,
    onSuccess: () => {
      onSuccess?.();
      handleClose();
    },
    onError: (error) => {
      console.error('File upload error:', error);
      setStep('preview');
    },
    onMessageSent: (message) => {
      updateChatLastMessage(chatId, message);
    },
  });

  // Обработка initialFiles и сброса режима при открытии
  useEffect(() => {
    if (open) {
      // Установить режим: initialMode приоритетнее, иначе первый из allowedModes, иначе 'file'
      if (initialMode) {
        setSelectedMode(initialMode);
      } else if (allowedModes && allowedModes.length > 0 && allowedModes[0]) {
        setSelectedMode(allowedModes[0]);
      } else {
        setSelectedMode('file');
      }

      setModeConfirmed(false);
      setCaption(initialCaption || '');

      // Если переданы начальные файлы, добавить их
      if (initialFiles && initialFiles.length > 0) {
        void addFiles(initialFiles).then(() => {
          // Если initialMode задан, сразу переходим к preview
          // Иначе остаемся в 'select' для выбора режима
          if (initialMode) {
            setModeConfirmed(true);
            setStep('preview');
          }
        });
      }
    }
  }, [open, allowedModes, initialFiles, initialMode, initialCaption, addFiles]);

  // Синхронизация caption с родительским компонентом
  useEffect(() => {
    if (onCaptionChange) {
      onCaptionChange(caption);
    }
  }, [caption, onCaptionChange]);

  const handleClose = useCallback(() => {
    if (isUploading) {
      cancel();
    }
    clearFiles();
    setStep('select');
    setSelectedMode('file');
    onOpenChange(false);
  }, [isUploading, cancel, clearFiles, onOpenChange]);

  // Log dialog open
  useEffect(() => {
    if (open) {
      fileLogger.logDialogOpen(chatId, chatType || 'private');
    }
  }, [open, chatId, chatType]);

  const handleFileSelect = useCallback(
    async (selectedFiles: FileList | null) => {
      if (!selectedFiles || selectedFiles.length === 0) return;

      const filesArray = Array.from(selectedFiles);

      // Log file selection
      filesArray.forEach(file => {
        fileLogger.logFileSelected(file, 'dialog');
      });

      // Validate file types based on selected mode
      const invalidFiles = filesArray.filter((file) => {
        switch (selectedMode) {
          case 'photo':
            return !file.type.startsWith('image/');
          case 'video':
            return !file.type.startsWith('video/');
          case 'audio':
            return !file.type.startsWith('audio/');
          default:
            return false;
        }
      });

      if (invalidFiles.length > 0) {
        const modeLabel = t(
          SEND_MODES.find((m) => m.value === selectedMode)?.labelKey ??
            'attachments.mode.file',
        );
        toast.error(
          t('attachments.dialog.wrongType'),
          t('attachments.dialog.wrongTypeFiles', {
            files: invalidFiles.map((f) => f.name).join(', '),
            mode: modeLabel,
          }),
        );
        return;
      }

      await addFiles(filesArray);
      if (filesArray.length > 0) {
        setStep('preview');
      }
    },
    [addFiles, selectedMode]
  );

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(true);
  }, []);

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
  }, []);

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setIsDragging(false);
      const droppedFiles = e.dataTransfer.files;
      if (droppedFiles && droppedFiles.length > 0) {
        Array.from(droppedFiles).forEach(file => {
          fileLogger.logFileDropped(file);
        });
      }
      void handleFileSelect(droppedFiles);
    },
    [handleFileSelect]
  );

  const handleSend = useCallback(async () => {
    if (files.length === 0) return;

    // Log send start
    const totalSize = files.reduce((acc, f) => acc + f.file.size, 0);
    fileLogger.logSendStart(chatId, files.length, totalSize);

    setStep('sending');
    try {
      await sendFiles(selectedMode, caption);
    } catch (error) {
      fileLogger.logSendError(chatId, undefined, error instanceof Error ? error.message : String(error));
      throw error;
    }
  }, [files, sendFiles, selectedMode, caption, chatId]);

  const getTotalSize = () => {
    return files.reduce((acc, f) => acc + f.file.size, 0);
  };

  const getCompressedSize = () => {
    return files.reduce(
      (acc, f) => acc + (f.processedFile?.compressedSize || f.file.size),
      0
    );
  };

  const totalSize = getTotalSize();
  const compressedSize = getCompressedSize();
  const savedBytes = totalSize - compressedSize;

  // Get title and description based on mode
  // Use Sheet on mobile, Dialog on desktop
  const DialogComponent = isMobile ? Sheet : Dialog;
  const ContentComponent = isMobile ? SheetContent : DialogContent;
  const HeaderComponent = isMobile ? SheetHeader : DialogHeader;
  const TitleComponent = isMobile ? SheetTitle : DialogTitle;
  const DescriptionComponent = isMobile ? SheetDescription : DialogDescription;
  const FooterComponent = isMobile ? SheetFooter : DialogFooter;

  return (
    <DialogComponent open={open} onOpenChange={handleClose}>
      <ContentComponent
        className={cn(
          // мобильный Sheet — снизу 90vh; десктоп — форма sm:max-w-md (D2)
          isMobile ? 'rounded-t-2xl !h-[90vh]' : 'sm:max-w-md',
          'max-h-[90vh] flex flex-col overflow-hidden'
        )}
        {...(isMobile && { side: 'bottom' as const })}
      >
        <HeaderComponent className="px-4 pt-4 pb-2 flex-shrink-0">
          <TitleComponent>
            {step === 'select' && (allowedModes && allowedModes.length === 1 ? getModeTitle(selectedMode) : t('attachments.dialog.title'))}
            {step === 'preview' && t('attachments.dialog.previewTitle')}
            {step === 'sending' && t('attachments.dialog.sendingTitle')}
          </TitleComponent>
          <DescriptionComponent>
            {step === 'select' && (allowedModes && allowedModes.length === 1 ? getModeDescription(selectedMode) : t('attachments.dialog.selectDescription'))}
            {step === 'preview' && t('attachments.dialog.previewDescription')}
            {step === 'sending' && t('attachments.dialog.sendingDescription')}
          </DescriptionComponent>
        </HeaderComponent>

        {/* Scrollable content area */}
        <div className="flex-1 overflow-y-auto px-4 py-2">
          {/* Step 1: Select mode and files */}
          {step === 'select' && (
            <FileSendSelectStep
              allowedModes={allowedModes}
              initialFiles={initialFiles}
              selectedMode={selectedMode}
              onSelectMode={(mode) => {
                setSelectedMode(mode);
                fileLogger.logModeSelected(mode, files.length);

                // If we have initial files (from drag & drop), immediately go to preview
                if (initialFiles && initialFiles.length > 0) {
                  setModeConfirmed(true);
                  setStep('preview');
                }
              }}
              isDragging={isDragging}
              onDragOver={handleDragOver}
              onDragLeave={handleDragLeave}
              onDrop={handleDrop}
              fileInputRef={fileInputRef}
              onFileSelect={(f) => { void handleFileSelect(f); }}
              files={files}
              onRemoveFile={removeFile}
              onProceedToPreview={() => {
                setModeConfirmed(true);
                setStep('preview');
              }}
            />
          )}

          {/* Step 2: Preview files */}
          {step === 'preview' && (
            <FileSendPreviewStep
              files={files}
              onRemoveFile={removeFile}
              selectedMode={selectedMode}
              totalSize={totalSize}
              compressedSize={compressedSize}
              savedBytes={savedBytes}
              fileInputRef={fileInputRef}
              onFileSelect={(f) => { void handleFileSelect(f); }}
              caption={caption}
              onCaptionChange={setCaption}
            />
          )}
          {/* Step 3: Sending progress */}
          {step === 'sending' && (
            <div className="space-y-6 py-4">
              <div className="flex items-center justify-center">
                <div className="relative">
                  <div className="w-16 h-16 rounded-full border-4 border-primary/20" />
                  <div
                    className="absolute inset-0 rounded-full border-4 border-primary border-t-transparent animate-spin"
                  />
                  <div className="absolute inset-0 flex items-center justify-center">
                    <span className="text-lg font-bold">{overallProgress}%</span>
                  </div>
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex justify-between text-sm">
                  <span className="text-muted-foreground">{t('attachments.dialog.sendingFiles')}</span>
                  <span className="font-medium">{files.filter(f => f.status === 'sent').length} / {files.length}</span>
                </div>
                <Progress value={overallProgress} className="h-2" />
              </div>

              <div className="space-y-2">
                {files.map((file) => (
                  <div key={file.id} className="flex items-center gap-2 text-sm">
                    {file.status === 'uploading' && <Loader2 className="h-4 w-4 animate-spin text-primary" />}
                    {file.status === 'sent' && <div className="h-4 w-4 rounded-full bg-success" />}
                    {file.status === 'error' && <AlertCircle className="h-4 w-4 text-destructive" />}
                    <span className="truncate flex-1">{file.file.name}</span>
                    <span className="text-muted-foreground">{file.progress}%</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Footer actions - always visible at bottom */}
        <FooterComponent className="gap-2 px-4 py-3 bg-background border-t flex-shrink-0">
          {step === 'preview' && (
            <>
              <Button
                variant="outline"
                onClick={handleClose}
                disabled={isUploading}
                className="max-lg:h-11 max-lg:px-8"
              >
                {t('common.cancel')}
              </Button>
              <Button
                onClick={handleSend}
                disabled={files.length === 0 || processing || files.every((f) => f.status === 'error')}
                className="max-lg:h-11 max-lg:px-8"
              >
                {processing ? (
                  <>
                    <Loader2 className="h-5 w-5 lg:h-4 lg:w-4 animate-spin" aria-hidden="true" />
                    {t('common.processing')}
                  </>
                ) : (
                  <>
                    <Send className="h-5 w-5 lg:h-4 lg:w-4" aria-hidden="true" />
                    {files.length > 0
                      ? t('attachments.dialog.sendWithCount', { count: files.length })
                      : t('attachments.dialog.send')}
                  </>
                )}
              </Button>
            </>
          )}

          {step === 'sending' && (
            <Button
              variant="destructive"
              onClick={cancel}
              className="max-lg:h-11 max-lg:px-8"
            >
              <X className="h-5 w-5 lg:h-4 lg:w-4" aria-hidden="true" />
              {t('attachments.dialog.cancelSending')}
            </Button>
          )}

          {step === 'select' && (
            <Button variant="outline" onClick={handleClose}>
              {t('common.cancel')}
            </Button>
          )}
        </FooterComponent>
      </ContentComponent>
    </DialogComponent>
  );
}

export default FileSendDialog;