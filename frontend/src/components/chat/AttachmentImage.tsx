/**
 * MessageAttachment - Component for displaying attachments in messages
 * Handles images, videos, audio, and files with decryption support
 */

import { AlertCircle, Download, Loader2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';

import { Button } from '@/components/ui/button';
import { useImageGallery } from '@/contexts/ImageGalleryContext';
import { t } from '@/i18n';
import { useMediaUrl } from '@/lib/media/media-resolver';
import { cn } from '@/lib/utils';
import { fileLogger } from '@/lib/utils/file-logger';
import type { Attachment } from '@/types';

import { uint8ArrayToBlob } from './attachment-utils';

interface MessageAttachmentProps {
  attachment: Attachment;
  decryptedData?: Uint8Array | null | undefined;
  isDecrypting?: boolean | undefined;
  decryptError?: string | undefined;
  className?: string | undefined;
  onClick?: (() => void) | undefined;
}


/**
 * Image attachment with click-to-gallery and E2EE data decoding.
 * Extracted from MessageAttachment.tsx (RULES.md §1.11).
 */

export function ImageAttachment({
  attachment,
  decryptedData,
  isDecrypting,
  decryptError,
  onClick,
}: MessageAttachmentProps) {
  const [src, setSrc] = useState<string | null>(null);
  const [loadError, setLoadError] = useState(false);
  useImageGallery();
  // Streamed media channel (audit rec. P1-2): resolves mediaId
  // attachments via download+decrypt when data/decryptedData are absent.
  const media = useMediaUrl(attachment);

  // Create src from decryptedData or attachment.data
  useEffect(() => {
    let url: string | null = null;

    if (decryptedData) {
      const blob = uint8ArrayToBlob(decryptedData, attachment.mimeType);
      url = URL.createObjectURL(blob);
      fileLogger.logDisplayRendered(attachment.id, 'image', attachment.fileName, decryptedData.byteLength);
    } else if (attachment.data) {
      url = `data:${attachment.mimeType};base64,${attachment.data}`;
      fileLogger.logDisplayRendered(attachment.id, 'image', attachment.fileName, attachment.data.length);
    } else if (media.url) {
      // Owned by useMediaUrl — excluded from the revoke cleanup below.
      url = media.url;
    }

    if (url) {
      setSrc(url);
      setLoadError(false);
    } else if (!media.isLoading) {
      setLoadError(true);
    }

    return () => {
      if (url && url.startsWith('blob:') && url !== media.url) {
        URL.revokeObjectURL(url);
      }
    };
  }, [decryptedData, attachment.data, attachment.mimeType, attachment.id, attachment.fileName, media.url, media.isLoading]);

  const handleDownload = useCallback(() => {
    let url = src;
    if (!url && attachment.data) {
      url = `data:${attachment.mimeType};base64,${attachment.data}`;
    }
    if (url) {
      fileLogger.logDownloadStart(attachment.id, attachment.fileName, attachment.size);
      const a = document.createElement('a');
      a.href = url;
      a.download = attachment.fileName;
      a.click();
      fileLogger.logDownloadComplete(attachment.id, attachment.fileName, 0);
    }
  }, [src, attachment.data, attachment.mimeType, attachment.fileName, attachment.size, attachment.id]);

  if (isDecrypting || media.isLoading) {
    return (
      <div className={cn(
        "relative w-full rounded-lg bg-muted flex items-center justify-center",
        "h-37.5 lg:max-w-75 lg:h-50"
      )}>
        <Loader2 className="h-6 w-6 lg:h-8 lg:w-8 animate-spin text-muted-foreground" aria-hidden="true" />
      </div>
    );
  }

  if (decryptError || loadError) {
    return (
      <div className={cn(
        "relative w-full rounded-lg bg-muted flex flex-col items-center justify-center gap-2 p-4",
        "h-37.5 lg:max-w-75 lg:h-50"
      )}>
        <AlertCircle className="h-6 w-6 lg:h-8 lg:w-8 text-destructive" aria-hidden="true" />
        <p className="text-muted-foreground text-center text-xs">{decryptError || t('attachments.imageLoadFailed')}</p>
      </div>
    );
  }

  if (!src) {
    return (
      <div className={cn(
        "relative w-full rounded-lg bg-muted flex items-center justify-center",
        "h-37.5 lg:max-w-75 lg:h-50"
      )}>
        <Loader2 className="h-6 w-6 lg:h-8 lg:w-8 animate-spin text-muted-foreground" aria-hidden="true" />
      </div>
    );
  }

  return (
    <div
      className={cn(
        "relative w-full rounded-lg overflow-hidden cursor-pointer group",
        "max-w-[85vw] lg:max-w-75"
      )}
    >
      <img
        src={src}
        alt={attachment.fileName}
        loading="lazy"
        className="w-full h-auto max-h-45 lg:max-h-75 object-cover bg-muted animate-pulse"
        onLoad={(e) => {
          e.currentTarget.classList.remove('animate-pulse', 'bg-muted');
        }}
        onError={() => {
          setLoadError(true);
          fileLogger.logDisplayError(attachment.id, 'image', attachment.fileName, 'Image load failed');
        }}
      />
      {/* Кнопка-оверлей «открыть»: прозрачный слой на всю картинку.
          Кнопка скачивания — сиблинг поверх (не вложена — валидный HTML). */}
      <button
        type="button"
        aria-label={attachment.fileName}
        className="absolute inset-0 bg-black/0 group-hover:bg-black/20 transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        onClick={() => onClick?.()}
      />
      <div
        className={cn(
          "absolute bottom-2 right-2 transition-opacity",
          "opacity-100 lg:opacity-0 lg:group-hover:opacity-100"
        )}
      >
        <Button
          variant="secondary"
          size="icon"
          aria-label={t('access.download')}
          className={cn(
            "bg-white/90 hover:bg-white",
            "h-10 w-10 lg:h-8 lg:w-8"
          )}
          onClick={(e) => {
            e.stopPropagation();
            handleDownload();
          }}
        >
          <Download className="h-5 w-5 lg:h-4 lg:w-4" aria-hidden="true" />
        </Button>
      </div>
    </div>
  );
}

