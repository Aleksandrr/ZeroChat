/**
 * Step 2 of the file-send dialog: file list, send-mode info, compression
 * summary, add-more button and the caption input. Extracted from
 * FileSendDialog.tsx (RULES.md §1.11).
 */

import { Upload } from 'lucide-react';
import type * as React from 'react';

import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Textarea } from '@/components/ui/textarea';
import type { FileUploadItem } from '@/hooks/useFileUpload';
import { t } from '@/i18n';
import type { SendMode } from '@/lib/media';
import { formatBytes } from '@/lib/media';

import { AttachmentPreviewList } from './AttachmentPreview';
import { SEND_MODES } from './file-send-modes';

export interface FileSendPreviewStepProps {
  files: FileUploadItem[];
  onRemoveFile: (index: number) => void;
  selectedMode: SendMode;
  totalSize: number;
  compressedSize: number;
  savedBytes: number;
  fileInputRef: React.RefObject<HTMLInputElement | null>;
  onFileSelect: (files: FileList | null) => void;
  caption: string;
  onCaptionChange: (caption: string) => void;
}

export function FileSendPreviewStep({
  files,
  onRemoveFile,
  selectedMode,
  totalSize,
  compressedSize,
  savedBytes,
  fileInputRef,
  onFileSelect,
  caption,
  onCaptionChange,
}: FileSendPreviewStepProps) {
  return (
            <div className="space-y-4">
              <div className="max-h-[40vh] overflow-y-auto">
                <AttachmentPreviewList
                  items={files}
                  onRemove={onRemoveFile}
                />
              </div>

              {/* Mode info - show selected mode */}
              <div className="flex items-center gap-2 p-3 rounded-lg bg-primary/5 border border-primary/10">
                <div className="text-sm">
                  <span className="font-medium">{t('attachments.preview.sendMode')} </span>
                  <span className="text-primary">
                    {t(SEND_MODES.find(m => m.value === selectedMode)?.labelKey ?? 'attachments.mode.file')}
                  </span>
                  <span className="text-muted-foreground ml-2">
                    ({t(SEND_MODES.find(m => m.value === selectedMode)?.descriptionKey ?? 'attachments.mode.fileDescription')})
                  </span>
                </div>
              </div>

              {/* Size info */}
              {files.some((f) => f.status === 'ready' || f.status === 'sent') && (
                <div className="flex items-center justify-between text-sm p-3 rounded-lg bg-muted/50">
                  <div className="text-muted-foreground">
                    <div>{t('attachments.preview.originalSize', { size: formatBytes(totalSize) })}</div>
                    <div>{t('attachments.preview.compressedSize', { size: formatBytes(compressedSize) })}</div>
                  </div>
                  {savedBytes > 0 && (
                    <div className="text-success font-medium">
                      {t('attachments.preview.saved', { size: formatBytes(savedBytes) })}
                    </div>
                  )}
                </div>
              )}

              {/* Add more files button */}
              <Button
                variant="outline"
                className="w-full max-lg:h-11 max-lg:px-8"
                onClick={() => fileInputRef.current?.click()}
              >
                <Upload className="h-5 w-5 lg:h-4 lg:w-4" aria-hidden="true" />
                {t('attachments.preview.addMore')}
              </Button>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept={SEND_MODES.find((m) => m.value === selectedMode)?.accept}
                onChange={(e) => onFileSelect(e.target.files)}
                className="hidden"
              />

              {/* Caption input — план 005 D1: FormField + Textarea-примитив
                  (единый фокус-паттерн) вместо raw label/textarea */}
              <FormField
                htmlFor="caption"
                label={t('attachments.preview.captionLabel')}
                hint={<div className="text-right">{caption.length}/1000</div>}
              >
                <Textarea
                  id="caption"
                  value={caption}
                  onChange={(e) => onCaptionChange(e.target.value)}
                  placeholder={t('attachments.preview.captionPlaceholder')}
                  className="resize-none min-h-25 max-h-50 lg:min-h-20 lg:max-h-37.5 lg:text-sm text-base"
                  maxLength={1000}
                />
              </FormField>
            </div>
  );
}
