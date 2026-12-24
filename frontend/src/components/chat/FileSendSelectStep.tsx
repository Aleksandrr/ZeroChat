/**
 * Step 1 of the file-send dialog: send-mode selection grid, drag & drop
 * zone and the initial-files preview. Extracted from FileSendDialog.tsx
 * (RULES.md §1.11).
 */

import { Upload } from 'lucide-react';
import type * as React from 'react';

import { Button } from '@/components/ui/button';
import type { FileUploadItem } from '@/hooks/useFileUpload';
import { t } from '@/i18n';
import type { SendMode } from '@/lib/media';
import { formatBytes } from '@/lib/media';
import { cn } from '@/lib/utils';

import { AttachmentPreviewList } from './AttachmentPreview';
import { SEND_MODES } from './file-send-modes';

export interface FileSendSelectStepProps {
  allowedModes?: SendMode[] | undefined;
  initialFiles?: File[] | undefined;
  selectedMode: SendMode;
  onSelectMode: (mode: SendMode) => void;
  isDragging: boolean;
  onDragOver: (e: React.DragEvent) => void;
  onDragLeave: (e: React.DragEvent) => void;
  onDrop: (e: React.DragEvent) => void;
  fileInputRef: React.RefObject<HTMLInputElement | null>;
  onFileSelect: (files: FileList | null) => void;
  files: FileUploadItem[];
  onRemoveFile: (index: number) => void;
  onProceedToPreview: () => void;
}

export function FileSendSelectStep({
  allowedModes,
  initialFiles,
  selectedMode,
  onSelectMode,
  isDragging,
  onDragOver,
  onDragLeave,
  onDrop,
  fileInputRef,
  onFileSelect,
  files,
  onRemoveFile,
  onProceedToPreview,
}: FileSendSelectStepProps) {

  return (
            <div className="space-y-4">
              {/* Mode selection */}
              {(!allowedModes || allowedModes.length > 1) && (
                <div className={'grid gap-3 grid-cols-1 lg:grid-cols-2'}>
                  {/* Show only photo and file modes for images (like Telegram) */}
                  {(() => {
                    const modesToShow = (initialFiles && initialFiles.length > 0)
                      ? SEND_MODES.filter(m => m.value === 'photo' || m.value === 'file')
                      : SEND_MODES.filter(mode => !allowedModes || allowedModes.includes(mode.value));

                    return modesToShow.map((modeConfig) => {
                      const Icon = modeConfig.icon;
                      const isSelected = selectedMode === modeConfig.value;

                      return (
                        <button
                          key={modeConfig.value}
                          onClick={() => onSelectMode(modeConfig.value)}
                          className={cn(
                            'flex flex-col items-center gap-2 rounded-lg border-2 transition-all',
                            'p-4',
                            isSelected
                              ? 'border-primary bg-primary/5 text-primary'
                              : 'border-border hover:border-primary/30 hover:bg-accent'
                          )}
                        >
                          <Icon className="h-6 w-6 lg:h-8 lg:w-8" aria-hidden="true" />
                          <div className="text-center">
                            <div className="text-sm lg:text-base font-semibold">{t(modeConfig.labelKey)}</div>
                            <div className="text-[10px] lg:text-xs text-muted-foreground mt-1">{t(modeConfig.descriptionKey)}</div>
                          </div>
                        </button>
                      );
                    });
                  })()}
                </div>
              )}

              {/* Drag & Drop zone - hide if initialFiles are present (we're in "select mode" flow) */}
              {(!initialFiles || initialFiles.length === 0) && (
                <>
                  <div className="relative">
                    {/* Скрытый input — сиблинг кнопки: интерактивный элемент
                        внутри button невалиден (§6.3, план 005 фаза C1) */}
                    <input
                      ref={fileInputRef}
                      type="file"
                      multiple
                      accept={SEND_MODES.find((m) => m.value === selectedMode)?.accept}
                      onChange={(e) => onFileSelect(e.target.files)}
                      className="hidden"
                      aria-hidden="true"
                      tabIndex={-1}
                    />
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      onDragOver={onDragOver}
                      onDragLeave={onDragLeave}
                      onDrop={onDrop}
                      className={cn(
                        'relative w-full flex flex-col items-center justify-center gap-3 rounded-lg border-2 border-dashed transition-all cursor-pointer text-center focus-visible:outline-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px]',
                        'p-6 lg:p-8',
                        isDragging
                          ? 'border-primary bg-primary/5'
                          : 'border-muted-foreground/25 hover:border-muted-foreground/50 hover:bg-accent/50'
                      )}
                    >
                      <div
                        className={cn(
                          'w-12 h-12 rounded-full flex items-center justify-center transition-colors',
                          isDragging ? 'bg-primary text-primary-foreground' : 'bg-muted'
                        )}
                      >
                        <Upload className="h-6 w-6" aria-hidden="true" />
                      </div>
                      <div className="text-center">
                        <p className="text-sm font-medium">
                          {isDragging ? t('attachments.select.dropHere') : t('attachments.select.dropTo')}
                        </p>
                        <p className="text-xs text-muted-foreground mt-1">{t('attachments.select.orClick')}</p>
                      </div>
                    </button>
                  </div>

                  <p className="text-xs text-muted-foreground text-center">
                    {t('attachments.select.maxSize', { size: formatBytes(10 * 1024 * 1024) })}
                  </p>
                </>
              )}

              {/* Show file preview on 'select' step if files are already added (e.g., from initialFiles) */}
              {files.length > 0 && (
                <div className="space-y-4">
                  <div className="text-sm font-medium">{t('attachments.select.selectedFiles')}</div>
                  <div className="max-h-[40vh] overflow-y-auto">
                    <AttachmentPreviewList
                      items={files}
                      onRemove={onRemoveFile}
                    />
                  </div>
                  {initialFiles && initialFiles.length > 0 && (
                    <Button
                      className="w-full max-lg:h-11 max-lg:px-8"
                      onClick={onProceedToPreview}
                    >
                      {t('common.next')}
                    </Button>
                  )}
                </div>
              )}
            </div>
  );
}
