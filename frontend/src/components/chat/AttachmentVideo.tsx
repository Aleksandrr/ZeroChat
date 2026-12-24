/**
 * MessageAttachment - Component for displaying attachments in messages
 * Handles images, videos, audio, and files with decryption support
 */

import { Download, Loader2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';

import { Button } from '@/components/ui/button';
import { t } from '@/i18n';
import { useMediaUrl } from '@/lib/media/media-resolver';
import { cn } from '@/lib/utils';
import { fileLogger } from '@/lib/utils/file-logger';
import type { Attachment } from '@/types';

import { uint8ArrayToBlob } from './attachment-utils';
import { FileAttachment } from './AttachmentFile';

interface MessageAttachmentProps {
  attachment: Attachment;
  decryptedData?: Uint8Array | null | undefined;
  isDecrypting?: boolean | undefined;
  decryptError?: string | undefined;
  className?: string | undefined;
  onClick?: (() => void) | undefined;
}


/**
 * Video attachments: inline player and video-message bubble.
 * Extracted from MessageAttachment.tsx (RULES.md §1.11).
 */

export function VideoAttachment({
  attachment,
  decryptedData,
  isDecrypting,
  decryptError,
}: MessageAttachmentProps) {
  const [src, setSrc] = useState<string | null>(null);
  const [loadError, setLoadError] = useState(false);
  const media = useMediaUrl(attachment);

  const fileName = attachment.fileName;

  useEffect(() => {
    let url: string | null = null;

    if (decryptedData) {
      const blob = uint8ArrayToBlob(decryptedData, attachment.mimeType);
      url = URL.createObjectURL(blob);
      fileLogger.logDisplayRendered(attachment.id, 'video', fileName, decryptedData.byteLength);
    } else if (attachment.data) {
      url = `data:${attachment.mimeType};base64,${attachment.data}`;
      fileLogger.logDisplayRendered(attachment.id, 'video', fileName, attachment.data.length);
    } else if (media.url) {
      url = media.url; // owned by useMediaUrl — not revoked here
    }

    if (url) {
      setSrc(url);
    } else if (!media.isLoading) {
      setLoadError(true);
    }

    return () => {
      if (url && url.startsWith('blob:') && url !== media.url) {
        URL.revokeObjectURL(url);
      }
    };
  }, [decryptedData, attachment.data, attachment.mimeType, attachment.id, fileName, media.url, media.isLoading]);

  const handleDownload = useCallback(() => {
    let url = src;
    if (!url && attachment.data) {
      url = `data:${attachment.mimeType};base64,${attachment.data}`;
    }
    if (url) {
      fileLogger.logDownloadStart(attachment.id, fileName, attachment.size);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      a.click();
      fileLogger.logDownloadComplete(attachment.id, fileName, 0);
    }
  }, [src, attachment.data, attachment.mimeType, fileName, attachment.size, attachment.id]);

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
    return <FileAttachment {...{ attachment, decryptedData, isDecrypting, decryptError }} />;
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
    <div className={cn(
      "relative w-full rounded-lg overflow-hidden bg-black",
      "max-w-[85vw] lg:max-w-75"
    )}>
      <video
        src={src}
        className="w-full h-auto max-h-45 lg:max-h-75"
        controls
        onError={() => {
          setLoadError(true);
          fileLogger.logDisplayError(attachment.id, 'video', fileName, 'Video load failed');
        }}
      >
        <track kind="captions" label="Captions not available" />
      </video>
      <div className={cn(
        "absolute top-2 right-2",
        "opacity-100 lg:opacity-0 lg:group-hover:opacity-100"
      )}>
        <Button
          variant="secondary"
          size="icon"
          aria-label={t('access.download')}
          className={cn(
            "bg-white/90 hover:bg-white",
            "h-10 w-10 lg:h-8 lg:w-8"
          )}
          onClick={handleDownload}
        >
          <Download className="h-5 w-5 lg:h-4 lg:w-4" aria-hidden="true" />
        </Button>
      </div>
    </div>
  );
}


export function VideoMessageAttachment({
  attachment,
  decryptedData,
  isDecrypting,
  decryptError,
}: MessageAttachmentProps) {
  const [src, setSrc] = useState<string | null>(null);
  const [loadError, setLoadError] = useState(false);
  const media = useMediaUrl(attachment);

  useEffect(() => {
    let url: string | null = null;
    if (decryptedData) {
      const blob = uint8ArrayToBlob(decryptedData, attachment.mimeType);
      url = URL.createObjectURL(blob);
    } else if (attachment.data) {
      url = `data:${attachment.mimeType};base64,${attachment.data}`;
    } else if (media.url) {
      url = media.url; // owned by useMediaUrl — not revoked here
    }
    if (url) setSrc(url);
    else if (!media.isLoading) setLoadError(true);
    return () => {
      if (url && url.startsWith('blob:') && url !== media.url) URL.revokeObjectURL(url);
    };
  }, [decryptedData, attachment.data, attachment.mimeType, attachment.id, media.url, media.isLoading]);

  if (isDecrypting || media.isLoading) {
    return (
      <div className={cn("relative rounded-lg bg-muted flex items-center justify-center", "w-50 h-37.5 lg:w-60 lg:h-45")}>
        <Loader2 className="h-5 w-5 lg:h-6 lg:w-6 animate-spin text-muted-foreground" aria-hidden="true" />
      </div>
    );
  }

  if (decryptError || loadError || !src) {
    return <FileAttachment {...{ attachment, decryptedData, isDecrypting, decryptError }} />;
  }

  return (
    <div className={cn(
      "relative rounded-lg overflow-hidden bg-black cursor-pointer",
      "w-50 h-37.5 lg:w-60 lg:h-45"
    )}>
      <video
        src={src}
        className="w-full h-full object-cover"
        autoPlay
        loop
        muted
        playsInline
        onError={() => setLoadError(true)}
      />
    </div>
  );
}

// Video note attachment («кружок») — round Telegram-style bubble.
// Wire contract (review #27 F-D, accepted): attachments whose fileName
// starts with `videonote-` render as circles; recorded front-camera,
// square-safe, autoplay-muted on scroll is NOT used — a кружок plays on
