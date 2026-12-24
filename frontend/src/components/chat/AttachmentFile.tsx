/**
 * MessageAttachment - Component for displaying attachments in messages
 * Handles images, videos, audio, and files with decryption support
 */

import { AlertCircle, Download, Loader2 } from 'lucide-react';
import { useCallback } from 'react';

import { Button } from '@/components/ui/button';
import { t } from '@/i18n';
import { formatBytes } from '@/lib/media';
import { useMediaUrl } from '@/lib/media/media-resolver';
import { cn } from '@/lib/utils';
import { fileLogger } from '@/lib/utils/file-logger';
import type { Attachment } from '@/types';

import { getAttachmentIcon } from './attachment-utils';

interface MessageAttachmentProps {
  attachment: Attachment;
  decryptedData?: Uint8Array | null | undefined;
  isDecrypting?: boolean | undefined;
  decryptError?: string | undefined;
  className?: string | undefined;
  onClick?: (() => void) | undefined;
}


/**
 * Generic file attachment card with download.
 * Extracted from MessageAttachment.tsx (RULES.md §1.11).
 */

export function FileAttachment({
  attachment,
  decryptedData: _decryptedData,
  isDecrypting,
  decryptError,
}: MessageAttachmentProps) {
  const FileIcon = getAttachmentIcon(attachment.type);
  const fileName = attachment.fileName;
  // Streamed media channel (audit rec. P1-2): file attachments without
  // inline data resolve their bytes on demand (download + decrypt).
  const media = useMediaUrl(attachment);

  const handleDownload = useCallback(() => {
    const url = attachment.data
      ? `data:${attachment.mimeType};base64,${attachment.data}`
      : media.url;
    if (url) {
      fileLogger.logDownloadStart(attachment.id, fileName, attachment.size);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      a.click();
      fileLogger.logDownloadComplete(attachment.id, fileName, 0);
    }
  }, [attachment.data, attachment.mimeType, fileName, attachment.size, attachment.id, media.url]);

  if (isDecrypting || media.isLoading) {
    return (
      <div className={cn(
        "flex items-center rounded-lg bg-muted w-full",
        "gap-2 p-2 h-12.5 lg:gap-3 lg:p-3 lg:max-w-75 lg:h-17.5"
      )}>
        <div className={cn(
          "rounded-lg bg-primary/10 flex items-center justify-center shrink-0",
          "w-8 h-8 lg:w-10 lg:h-10"
        )}>
          <Loader2 className="h-4 w-4 lg:h-5 lg:w-5 animate-spin text-primary" aria-hidden="true" />
        </div>
        <div className="flex-1 min-w-0">
          <p className="text-[10px] lg:text-sm font-medium truncate text-foreground">{fileName}</p>
          <p className="text-muted-foreground text-[10px] lg:text-xs">{t('attachments.decrypting')}</p>
        </div>
      </div>
    );
  }

  if (decryptError) {
    return (
      <div className={cn(
        "flex items-center rounded-lg bg-destructive/10 w-full",
        "gap-2 p-2 h-12.5 lg:gap-3 lg:p-3 lg:max-w-75 lg:h-17.5"
      )}>
        <div className={cn(
          "rounded-lg bg-destructive/20 flex items-center justify-center shrink-0",
          "w-8 h-8 lg:w-10 lg:h-10"
        )}>
          <AlertCircle className="h-4 w-4 lg:h-5 lg:w-5 text-destructive" aria-hidden="true" />
        </div>
        <div className="flex-1 min-w-0">
          <p className="text-xs lg:text-sm font-medium truncate">{fileName}</p>
          <p className="text-xs text-destructive">{decryptError}</p>
        </div>
      </div>
    );
  }

  return (
    <div className={cn(
      "flex items-center rounded-lg bg-muted w-full",
      "gap-2 p-2 max-w-[90vw] lg:gap-3 lg:p-3 lg:max-w-75"
    )}>
      <div className={cn(
        "rounded-lg bg-primary/10 flex items-center justify-center shrink-0",
        "w-8 h-8 lg:w-10 lg:h-10"
      )}>
        <FileIcon className="h-4 w-4 lg:h-5 lg:w-5 text-primary" aria-hidden="true" />
      </div>
        <div className="flex-1 min-w-0">
          <p className="text-[10px] lg:text-sm font-medium truncate text-foreground">{fileName}</p>
          <p className="text-muted-foreground text-[10px] lg:text-xs">{formatBytes(attachment.size)}</p>
        </div>
      <Button
        variant="ghost"
        size="icon"
        aria-label={t('access.download')}
        className="shrink-0 h-8 w-8"
        onClick={handleDownload}
        disabled={!attachment.data && !media.url}
      >
        <Download className="h-4 w-4" aria-hidden="true" />
      </Button>
    </div>
  );
}
