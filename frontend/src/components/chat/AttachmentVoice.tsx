/**
 * Voice message attachment — compact bubble with waveform scrubber and
 * playback. Extracted from MessageAttachment.tsx (RULES.md §1.11).
 */

/**
 * MessageAttachment - Component for displaying attachments in messages
 * Handles images, videos, audio, and files with decryption support
 */

import { AlertCircle, Loader2, Pause, Play } from 'lucide-react';
import * as React from 'react';
import { useEffect, useState } from 'react';

import { Button } from '@/components/ui/button';
import { t } from '@/i18n';
import { useMediaUrl } from '@/lib/media/media-resolver';
import { cn } from '@/lib/utils';
import { fileLogger } from '@/lib/utils/file-logger';

import { uint8ArrayToBlob } from './attachment-utils';
import type { MessageAttachmentProps } from './MessageAttachment';

// Voice attachment - compact design for voice messages
export function VoiceAttachment({
    attachment,
    decryptedData,
    isDecrypting,
    decryptError,
  }: MessageAttachmentProps) {
    const [src, setSrc] = useState<string | null>(null);
    const [isPlaying, setIsPlaying] = useState(false);
    const [currentTime, setCurrentTime] = useState(0);
    const [duration, setDuration] = useState(0);
  const [playbackRate, setPlaybackRate] = useState(1);
    const audioRef = React.useRef<HTMLAudioElement>(null);
    const media = useMediaUrl(attachment);

    const fileName = attachment.fileName;

    // Round to 1 decimal place to avoid floating point precision issues
    const roundTo1Decimal = (num: number) => Math.round(num * 10) / 10;

    useEffect(() => {
      let url: string | null = null;

      if (decryptedData) {
        const blob = uint8ArrayToBlob(decryptedData, attachment.mimeType);
        url = URL.createObjectURL(blob);
        fileLogger.logDisplayRendered(attachment.id, 'voice', fileName, decryptedData.byteLength);
      } else if (attachment.data) {
        url = `data:${attachment.mimeType};base64,${attachment.data}`;
        fileLogger.logDisplayRendered(attachment.id, 'voice', fileName, attachment.data.length);
      } else if (media.url) {
        url = media.url; // owned by useMediaUrl — not revoked here
      }

      if (url) {
        setSrc(url);
      }

      return () => {
        if (url && url.startsWith('blob:') && url !== media.url) {
          URL.revokeObjectURL(url);
        }
      };
    }, [decryptedData, attachment.data, attachment.mimeType, attachment.id, fileName, media.url, media.isLoading]);

    const togglePlay = async () => {
      if (audioRef.current) {
        if (isPlaying) {
          audioRef.current.pause();
        } else {
          try {
            await audioRef.current.play();
          } catch (error) {
            console.error('Failed to play voice message:', error);
          }
        }
      }
    };

    const formatTime = (time: number) => {
      const minutes = Math.floor(time / 60);
      const seconds = Math.floor(time % 60);
      return `${minutes}:${seconds.toString().padStart(2, '0')}`;
    };

  if (isDecrypting || media.isLoading) {
    return (
      <div className="flex items-center gap-2 p-2 rounded-lg bg-muted w-full max-w-full sm:max-w-62.5">
        <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
        <span className="text-xs text-muted-foreground">{t('attachments.loading')}</span>
      </div>
    );
  }

  if (decryptError) {
    return (
      <div className="flex items-center gap-2 p-2 rounded-lg bg-destructive/10 w-full max-w-full sm:max-w-62.5">
        <AlertCircle className="h-4 w-4 text-destructive" />
        <span className="text-xs text-destructive">{decryptError}</span>
      </div>
    );
  }

  if (!src) {
    return (
      <div className="flex items-center gap-2 p-2 rounded-lg bg-muted w-full max-w-full sm:max-w-62.5">
        <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
        <span className="text-xs text-muted-foreground">{t('attachments.loading')}</span>
      </div>
    );
  }

  return (
    <div className={cn(
      "flex items-center rounded-lg bg-muted w-full",
      "gap-2 p-2 max-w-[90vw] lg:max-w-62.5"
    )}>
      <Button
        variant="secondary"
        size="icon"
        aria-label={isPlaying ? t('access.pause') : t('access.play')}
        className={cn(
          "rounded-full shrink-0",
          "h-8 w-8"
        )}
        onClick={togglePlay}
      >
        {isPlaying ? <Pause className="h-4 w-4 lg:h-3 lg:w-3" aria-hidden="true" /> : <Play className="h-4 w-4 lg:h-3 lg:w-3" aria-hidden="true" />}
      </Button>

      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2">
          <span className="text-xs text-muted-foreground">
            {formatTime(currentTime)} / {formatTime(duration || 0)}
          </span>
          <button
            type="button"
            onClick={() => {
              const rates = [1, 1.5, 2];
              const next = rates[(rates.indexOf(playbackRate) + 1) % rates.length] ?? 1;
              setPlaybackRate(next);
              if (audioRef.current) audioRef.current.playbackRate = next;
            }}
            className="text-muted-foreground hover:text-foreground transition-colors text-[10px] sm:text-xs"
            title={t('attachments.playbackRate')}
          >
            {playbackRate}x
          </button>
        </div>
        {/* Waveform peaks (Telegram-style bars) when available; classic
            range slider as the fallback (computeWaveform failed or an old
            message from before the peaks travelled in the E2EE content). */}
        {attachment.waveform && attachment.waveform.length > 0 ? (
          <div
            className="flex items-center gap-[2px] w-full h-8 mt-1 cursor-pointer"
            role="slider"
            tabIndex={0}
            aria-label={t('attachments.playbackPosition')}
            aria-valuemin={0}
            aria-valuemax={roundTo1Decimal(duration) || 100}
            aria-valuenow={roundTo1Decimal(currentTime)}
            onClick={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
              const time = roundTo1Decimal(ratio * (duration || 0));
              setCurrentTime(time);
              if (audioRef.current) audioRef.current.currentTime = time;
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                const delta = e.key === 'ArrowLeft' ? -5 : 5;
                const time = roundTo1Decimal(Math.min(duration || 0, Math.max(0, currentTime + delta)));
                setCurrentTime(time);
                if (audioRef.current) audioRef.current.currentTime = time;
              }
            }}
          >
            {attachment.waveform.map((peak: number, i: number) => {
              const total = attachment.waveform!.length;
              // Highlight bars up to the current playback position.
              const played = duration > 0 ? currentTime / duration : 0;
              const isPlayed = i / total <= played;
              return (
                <div
                  key={i}
                  className={cn(
                    "flex-1 rounded-full transition-colors",
                    isPlayed ? "bg-primary" : "bg-muted-foreground/40"
                  )}
                  style={{ height: `${Math.max(8, Math.round(peak * 100))}%` }}
                />
              );
            })}
          </div>
        ) : (
        <input
          type="range"
          min={0}
          max={roundTo1Decimal(duration) || 100}
          step="0.1"
          value={roundTo1Decimal(currentTime)}
          onChange={(e) => {
            const time = parseFloat(e.target.value);
            const roundedTime = roundTo1Decimal(time);
            setCurrentTime(roundedTime);
            if (audioRef.current) {
              audioRef.current.currentTime = roundedTime;
            }
          }}
          className="w-full h-1 accent-primary"
        />
        )}
      </div>

      <audio
        ref={audioRef}
        src={src}
        preload="metadata"
        onTimeUpdate={() => {
          if (audioRef.current) {
            const now = audioRef.current.currentTime;
            const dur = audioRef.current.duration;
            setCurrentTime(roundTo1Decimal(now));
            // Ensure slider reaches end when audio ends
            if (audioRef.current.ended) {
              setCurrentTime(roundTo1Decimal(dur));
            }
          }
        }}
        onLoadedMetadata={() => {
          if (audioRef.current) {
            const dur = audioRef.current.duration;
            if (!isNaN(dur) && dur > 0) {
              setDuration(roundTo1Decimal(dur));
            }
          }
        }}
        onLoadedData={() => {
          // Fallback for some browsers that don't fire onLoadedMetadata reliably
          if (audioRef.current && duration === 0) {
            const dur = audioRef.current.duration;
            if (!isNaN(dur) && dur > 0) {
              setDuration(roundTo1Decimal(dur));
            }
          }
        }}
        onCanPlay={() => {
          // Another fallback: when audio can be played, duration should be available
          if (audioRef.current) {
            const dur = audioRef.current.duration;
            if (!isNaN(dur) && dur > 0 && duration !== dur) {
              setDuration(roundTo1Decimal(dur));
            }
          }
        }}
        onPlay={() => {
          // Ensure duration is set when playback starts
          if (audioRef.current && duration === 0) {
            const dur = audioRef.current.duration;
            if (!isNaN(dur) && dur > 0) {
              setDuration(roundTo1Decimal(dur));
            }
          }
          setIsPlaying(true);
        }}
        onPlaying={() => {
          // Additional check when actually playing (after buffering)
          if (audioRef.current && duration === 0) {
            const dur = audioRef.current.duration;
            if (!isNaN(dur) && dur > 0) {
              setDuration(roundTo1Decimal(dur));
            }
          }
        }}
        onPause={() => setIsPlaying(false)}
        onEnded={() => {
          setIsPlaying(false);
          // Ensure we show full duration when ended
          if (audioRef.current) {
            setCurrentTime(roundTo1Decimal(audioRef.current.duration));
          }
        }}
        onError={(e) => {
          console.error('Voice audio error:', e);
          fileLogger.logDisplayError(attachment.id, 'voice', fileName, 'Voice message load failed');
        }}
        className="hidden"
      >
        <track kind="captions" label="Captions not available" />
      </audio>
    </div>
  );
}

