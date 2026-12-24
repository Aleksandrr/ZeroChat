/**
 * MediaRecordButton — Telegram-style media recording button.
 *
 * Gestures:
 *   - Short tap: toggle voice/video mode
 *   - Long press: start recording
 *   - Release: stop & send
 *   - Swipe up: lock recording (hands-free)
 *   - Swipe left: cancel
 *
 * When locked, shows a panel with Stop and Cancel buttons.
 * When recording, shows timer + swipe hints.
 *
 * Camera flip button appears in video mode.
 */

import { Aperture, Camera, Lock, Mic, Square, Video, X } from 'lucide-react';
import { useEffect } from 'react';

import { type MediaMode,useMediaRecordGesture } from '@/hooks/useMediaRecordGesture';
import { t } from '@/i18n';
import { cn } from '@/lib/utils';

interface MediaRecordButtonProps {
  /** Current media mode (voice or video) */
  mode: MediaMode;
  /** Toggle between voice and video mode */
  onToggleMode: () => void;
  /** Start recording */
  onStartRecording: () => void;
  /** Stop recording and send (opens FileSendDialog) */
  onStopAndSend: () => void;
  /** Cancel recording (discard) */
  onCancel: () => void;
  /** Recording timer in seconds */
  recordingTime: number;
  /** Whether recording is currently active (from parent state) */
  isRecording: boolean;
  /** Whether video preview is shown (video mode only) */
  isVideoRecording: boolean;
  /** Camera flip handler (video mode only) */
  onFlipCamera?: (() => void) | undefined;
  /** Disabled state */
  disabled?: boolean;
}

function formatTime(seconds: number) {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

/** Icon for the current media mode (idle + recording states). */
function ModeIcon({ mode, className }: { mode: MediaMode; className?: string }) {
  if (mode === 'voice') return <Mic className={className} />;
  if (mode === 'videonote') return <Aperture className={className} />;
  return <Video className={className} />;
}

/** Human label for the current media mode. */
function modeLabel(mode: MediaMode, recording: boolean): string {
  if (mode === 'voice') return recording ? t('composer.mode.voiceRecording') : t('composer.mode.voice');
  if (mode === 'videonote') return recording ? t('composer.mode.videonoteRecording') : t('composer.mode.videonote');
  return recording ? t('composer.mode.videoRecording') : t('composer.mode.video');
}

export function MediaRecordButton({
  mode,
  onToggleMode,
  onStartRecording,
  onStopAndSend,
  onCancel,
  recordingTime,
  isRecording,
  isVideoRecording,
  onFlipCamera,
  disabled,
}: MediaRecordButtonProps) {
  // План 005 D4: тач-таргеты и иконки — CSS-брейкпоинты (44/40px, 24/20px)
  const buttonSize = 'h-11 w-11 lg:h-10 lg:w-10';
  const iconSize = 'h-6 w-6 lg:h-5 lg:w-5';

  const {
    state: gestureState,
    swipeDirection,
    swipeDistance,
    isLocked,
    handlers,
    stopLockedRecording,
    cancelLockedRecording,
  } = useMediaRecordGesture({
    onToggleMode,
    onStartRecording,
    onStopAndSend,
    onLock: () => undefined, // Lock is handled internally
    onCancel,
    longPressDelay: 350,
    swipeThreshold: 50,
  });

  const isActivelyRecording = isRecording || isVideoRecording || gestureState === 'recording' || gestureState === 'locked';
  const isPressed = gestureState === 'pressing' || gestureState === 'recording';
  const showCancelHint = swipeDirection === 'left' && swipeDistance > 20;
  const showLockHint = swipeDirection === 'up' && swipeDistance > 20;

  // Auto-cancel when swipe distance exceeds threshold significantly
  useEffect(() => {
    if (swipeDirection === 'left' && swipeDistance > 120 && isActivelyRecording && !isLocked) {
      onCancel();
    }
  }, [swipeDirection, swipeDistance, isActivelyRecording, isLocked, onCancel]);

  // U9: removed dead useEffect that called stopLockedRecording() while in the
  // 'recording' gesture state. stopLockedRecording is a no-op unless
  // isLockedRef.current === true, which is only set in handleTouchEnd after a
  // successful swipe-up gesture — so this effect never had any effect. The
  // actual lock transition happens in useMediaRecordGesture.handleTouchEnd
  // (lines 135-139 of that file), and stopLockedRecording is still used by
  // the locked panel Stop button below.

  // Locked recording panel
  if (isLocked || gestureState === 'locked') {
    return (
      <div className="flex items-center gap-2 shrink-0">
        {/* Timer */}
        <div className="flex items-center gap-2 px-3 py-2 rounded-full bg-destructive/10 border border-destructive/20">
          <div className="w-2.5 h-2.5 rounded-full bg-destructive animate-pulse" />
          <span className="text-sm font-medium text-destructive">
            {formatTime(recordingTime)}
          </span>
        </div>
        {/* Stop button */}
        <button
          type="button"
          onClick={stopLockedRecording}
          aria-label={t('composer.stopRecording')}
          className={cn(
            'flex items-center justify-center rounded-full bg-primary text-primary-foreground hover:bg-primary/90 transition-colors h-11 w-11 lg:h-10 lg:w-10'
          )}
          title={t('composer.stopRecording')}
        >
          <Square className="h-5 w-5 lg:h-4 lg:w-4 fill-current" />
        </button>
        {/* Cancel button */}
        <button
          type="button"
          onClick={cancelLockedRecording}
          aria-label={t('composer.cancelRecording')}
          className={cn(
            'flex items-center justify-center rounded-full bg-destructive/10 text-destructive hover:bg-destructive/20 transition-colors h-11 w-11 lg:h-10 lg:w-10'
          )}
          title={t('composer.cancelRecording')}
        >
          <X className={iconSize} />
        </button>
      </div>
    );
  }

  // Recording indicator (not locked)
  if (isActivelyRecording) {
    return (
      <div className="flex items-center gap-1 shrink-0">
        {/* Cancel zone (visible when swiping left) */}
        {showCancelHint && (
          <div className="flex items-center gap-1 px-2 text-destructive">
            <X className="h-4 w-4" aria-hidden="true" />
            <span className="text-xs font-medium">{t('composer.cancelRecording')}</span>
          </div>
        )}
        {/* Lock zone (visible when swiping up) */}
        {showLockHint && (
          <div className="flex items-center gap-1 px-2 text-primary">
            <Lock className="h-4 w-4" aria-hidden="true" />
            <span className="text-xs font-medium">{t('composer.lockRecording')}</span>
          </div>
        )}
        {/* Main recording button */}
        <button
          type="button"
          {...handlers}
          disabled={disabled}
          aria-label={modeLabel(mode, true)}
          className={cn(
            'flex items-center justify-center rounded-full transition-all shrink-0 select-none touch-none focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
            buttonSize,
            isPressed ? 'bg-destructive/20 scale-110' : 'bg-destructive/10',
            swipeDirection === 'left' && 'translate-x-[-20px]',
            swipeDirection === 'up' && '-translate-y-[10px]',
          )}
          title={modeLabel(mode, true)}
        >
          <ModeIcon mode={mode} className={cn(iconSize, 'text-destructive animate-pulse')} />
        </button>
        {/* Camera flip button (video mode only) */}
        {mode === 'video' && onFlipCamera && (
          <button
            type="button"
            onClick={onFlipCamera}
            aria-label={t('composer.flipCamera')}
            className={cn(
              'flex items-center justify-center rounded-full bg-muted hover:bg-muted/80 transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 h-9 w-9 lg:h-8 lg:w-8'
            )}
            title={t('composer.flipCamera')}
          >
            <Camera className="h-5 w-5 lg:h-4 lg:w-4 lg:text-muted-foreground" />
          </button>
        )}
      </div>
    );
  }

  // Idle state — show mode toggle button
  return (
    <button
      type="button"
      {...handlers}
      disabled={disabled}
      aria-label={modeLabel(mode, false)}
      className={cn(
        'flex items-center justify-center rounded-full transition-all shrink-0 select-none touch-none focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
        buttonSize,
        'text-muted-foreground hover:text-foreground hover:bg-muted/50',
        isPressed && 'scale-90',
      )}
      title={modeLabel(mode, false)}
    >
      <ModeIcon mode={mode} className={iconSize} />
    </button>
  );
}
