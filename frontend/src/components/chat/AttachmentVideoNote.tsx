/**
 * MessageAttachment - Component for displaying attachments in messages
 * Handles images, videos, audio, and files with decryption support
 */

import { Loader2, Play, Volume2, VolumeX } from 'lucide-react';
import type * as React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';

import { t } from '@/i18n';
import { useMediaUrl } from '@/lib/media/media-resolver';
import { cn } from '@/lib/utils';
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
 * Round video note («кружок») attachment with round-bubble playback.
 * Extracted from MessageAttachment.tsx (RULES.md §1.11).
 */

export function VideoNoteAttachment({
  attachment,
  decryptedData,
  isDecrypting,
  decryptError,
}: MessageAttachmentProps) {
  const [src, setSrc] = useState<string | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [progress, setProgress] = useState(0); // 0..1 around the ring
  const [muted, setMuted] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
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

  const togglePlay = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      // Start from the top when the previous play finished.
      if (video.ended) video.currentTime = 0;
      void video.play();
    } else {
      video.pause();
    }
  }, []);

  const toggleMute = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    setMuted((m) => !m);
  }, []);

  if (isDecrypting || media.isLoading) {
    return (
      <div className={cn(
        "relative rounded-full bg-muted flex items-center justify-center shrink-0",
        "w-50 h-50 lg:w-60 lg:h-60"
      )}>
        <Loader2 className="h-6 w-6 lg:h-8 lg:w-8 animate-spin text-muted-foreground" aria-hidden="true" />
      </div>
    );
  }

  if (decryptError || loadError || !src) {
    return <FileAttachment {...{ attachment, decryptedData, isDecrypting, decryptError }} />;
  }

  const size = 200; // canvas-размер кадра; CSS-габариты — w-50 lg:w-60
  const radius = size / 2 - 3;
  const circumference = 2 * Math.PI * radius;

  return (
    <div
      className={cn(
        "relative rounded-full overflow-hidden bg-black cursor-pointer shrink-0 select-none",
        "w-50 h-50 lg:w-60 lg:h-60"
      )}
    >
      <video
        ref={videoRef}
        src={src}
        className="w-full h-full object-cover"
        muted={muted}
        playsInline
        preload="metadata"
        onError={() => setLoadError(true)}
        onPlay={() => setIsPlaying(true)}
        onPause={() => setIsPlaying(false)}
        onEnded={() => setIsPlaying(false)}
        onTimeUpdate={(e) => {
          const v = e.currentTarget;
          if (v.duration > 0 && Number.isFinite(v.duration)) {
            setProgress(v.currentTime / v.duration);
          }
        }}
      >
        <track kind="captions" label={t('attachments.captionsUnavailable')} />
      </video>

      {/* Play overlay when paused */}
      {!isPlaying && (
        <div className="absolute inset-0 flex items-center justify-center bg-black/20">
          <div className={cn(
            "rounded-full bg-black/50 flex items-center justify-center",
            "w-12 h-12 lg:w-14 lg:h-14"
          )}>
            <Play className="h-6 w-6 lg:h-7 lg:w-7 text-white fill-white ml-0.5" aria-hidden="true" />
          </div>
        </div>
      )}

      {/* Кнопка-оверлей «воспроизвести/пауза»: прозрачный слой на весь
          кружок. Кнопка звука — сиблинг поверх (не вложена — валидный HTML). */}
      <button
        type="button"
        aria-label={t('attachments.videonotePlay')}
        className="absolute inset-0 z-10 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        onClick={togglePlay}
      />

      {/* Mute toggle */}
      <button
        type="button"
        className="absolute bottom-2 right-2 z-20 rounded-full bg-black/50 p-1.5 text-white hover:bg-black/70 transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        onClick={toggleMute}
        aria-label={muted ? t('attachments.videonoteUnmute') : t('attachments.videonoteMute')}
      >
        {muted ? <VolumeX className="h-4 w-4" aria-hidden="true" /> : <Volume2 className="h-4 w-4" aria-hidden="true" />}
      </button>

      {/* Circular progress ring (SVG, does not intercept clicks) */}
      <svg
        className="absolute inset-0 pointer-events-none -rotate-90"
        width={size}
        height={size}
        viewBox={`0 0 ${size} ${size}`}
      >
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="white"
          strokeOpacity={0.25}
          strokeWidth={3}
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="white"
          strokeWidth={3}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={circumference * (1 - progress)}
        />
      </svg>
    </div>
  );
}

