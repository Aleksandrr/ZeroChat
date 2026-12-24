/**
 * AttachmentPreview - Component for displaying file preview before sending
 * Shows thumbnail, file info, and status
 */

import { AlertCircle, CheckCircle2,File, FileText, Image, Loader2, Music, Video, X } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import type { FileUploadItem } from '@/hooks/useFileUpload';
import { t } from '@/i18n';
import { formatBytes } from '@/lib/media';
import { cn } from '@/lib/utils';

interface AttachmentPreviewProps {
  item: FileUploadItem;
  onRemove: () => void;
  className?: string;
}

// Get icon based on file type
function getFileIcon(mimeType: string) {
  if (mimeType.startsWith('image/')) return Image;
  if (mimeType.startsWith('video/')) return Video;
  if (mimeType.startsWith('audio/')) return Music;
  if (mimeType.includes('pdf')) return FileText;
  return File;
}

// Get status icon
function StatusIcon({ status }: { status: FileUploadItem['status'] }) {
  switch (status) {
    case 'processing':
      return <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />;
    case 'uploading':
      return <Loader2 className="h-4 w-4 animate-spin text-primary" />;
    case 'sent':
      return <CheckCircle2 className="h-4 w-4 text-success" />;
    case 'error':
      return <AlertCircle className="h-4 w-4 text-destructive" />;
    default:
      return null;
  }
}

// Get status text
function StatusText({ item }: { item: FileUploadItem }) {
  const { status, processedFile } = item;
  
  switch (status) {
    case 'pending':
      return (
        <span className="text-xs text-muted-foreground">
          {t('attachments.status.added', { size: formatBytes(item.file.size) })}
        </span>
      );
    case 'processing':
      return <span className="text-xs text-muted-foreground">{t('common.processing')}</span>;
    case 'uploading':
      return <span className="text-xs text-primary">{t('attachments.status.uploading')}</span>;
    case 'sent':
      return (
        <span className="text-xs text-success">
          {t('attachments.status.sent')}
          {processedFile?.wasCompressed && (
            <span className="ml-1 text-muted-foreground">
              {t('attachments.status.compressed', {
                percent: Math.round((1 - (processedFile.compressedSize / processedFile.originalSize)) * 100),
              })}
            </span>
          )}
        </span>
      );
    case 'error':
      return <span className="text-xs text-destructive">{item.error || t('attachments.status.error')}</span>;
    case 'ready':
      if (processedFile?.wasCompressed) {
        const savedPercent = Math.round(
          (1 - processedFile.compressedSize / processedFile.originalSize) * 100
        );
        return (
          <span className="text-xs text-muted-foreground">
            {formatBytes(processedFile.compressedSize)}
            <span className="ml-1 text-success">
              {t('attachments.status.saved', { percent: savedPercent })}
            </span>
          </span>
        );
      }
      return <span className="text-xs text-muted-foreground">{formatBytes(item.file.size)}</span>;
    default:
      return null;
  }
}

export function AttachmentPreview({ item, onRemove, className }: AttachmentPreviewProps) {
  const { file, thumbnail, status, progress, processedFile } = item;
  const FileIcon = getFileIcon(processedFile?.mimeType || file.type);
  const isImage = (processedFile?.mimeType || file.type).startsWith('image/');
  const showThumbnail = thumbnail && isImage;

  return (
    <div
      className={cn(
        'relative flex items-center rounded-lg border bg-card',
        'gap-2 p-2 lg:gap-3 lg:p-3',
        status === 'error' && 'border-destructive/50 bg-destructive/5',
        status === 'sent' && 'border-success/30 bg-success/10',
        className
      )}
    >
      {/* Thumbnail or Icon */}
      <div className="relative flex-shrink-0">
        {showThumbnail ? (
          <div className={cn(
            "relative rounded-md overflow-hidden bg-muted",
            "w-12 h-12 lg:w-16 lg:h-16"
          )}>
            <img
              src={thumbnail}
              alt={file.name}
              className="w-full h-full object-cover"
            />
            {status === 'processing' && (
              <div className="absolute inset-0 bg-black/40 flex items-center justify-center">
                <Loader2 className="h-4 w-4 lg:h-5 lg:w-5 text-white animate-spin" aria-hidden="true" />
              </div>
            )}
          </div>
        ) : (
          <div
            className={cn(
              'rounded-lg flex items-center justify-center',
              'w-10 h-10 lg:w-12 lg:h-12',
              isImage && 'bg-primary/10 text-primary',
              file.type.startsWith('video/') && 'bg-primary/10 text-primary',
              file.type.startsWith('audio/') && 'bg-warning/10 text-warning',
              !isImage && !file.type.startsWith('video/') && !file.type.startsWith('audio/') && 'bg-muted text-muted-foreground'
            )}
          >
            <FileIcon className="h-5 w-5 lg:h-6 lg:w-6" aria-hidden="true" />
          </div>
        )}
      </div>

      {/* File Info */}
      <div className="flex-1 min-w-0">
        <p className="text-xs lg:text-sm font-medium break-words" title={processedFile?.fileName || file.name}>
          {processedFile?.fileName || file.name}
        </p>
        <div className="flex items-center gap-2 mt-0.5">
          <StatusIcon status={status} />
          <StatusText item={item} />
        </div>

        {/* Progress bar for uploading/processing */}
        {(status === 'uploading' || status === 'processing') && (
          <div className="mt-1 lg:mt-2">
            <Progress value={progress} className="h-1" />
          </div>
        )}
      </div>

      {/* Remove button */}
      {status !== 'sent' && status !== 'uploading' && (
        <Button
          variant="ghost"
          size="icon"
          aria-label={t('composer.removeAttachment')}
          className={cn(
            "flex-shrink-0 text-muted-foreground hover:text-destructive",
            "h-8 w-8 lg:h-7 lg:w-7"
          )}
          onClick={onRemove}
          disabled={status === 'processing'}
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </Button>
      )}
    </div>
  );
}

// Grid layout for multiple attachments
interface AttachmentPreviewListProps {
  items: FileUploadItem[];
  onRemove: (index: number) => void;
  className?: string;
}

export function AttachmentPreviewList({ items, onRemove, className }: AttachmentPreviewListProps) {
  if (items.length === 0) return null;

  return (
    <div className={cn('space-y-2', className)}>
      {items.map((item, index) => (
        <AttachmentPreview
          key={item.id}
          item={item}
          onRemove={() => onRemove(index)}
        />
      ))}
    </div>
  );
}

export default AttachmentPreview;
