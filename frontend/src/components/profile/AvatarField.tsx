/**
 * AvatarField — shared avatar upload control (feature: avatar system).
 *
 * Used by ProfileModal (user avatar), GroupEditDialog and
 * GroupChatCreateDialog (group avatars). Clicking / Enter / Space opens
 * the native file picker; the picked file is resized client-side
 * (lib/avatar/resize.ts) and surfaced through onChange as a data-URI
 * (or null when removed). Rendering of the current value is delegated
 * to the fallback prop so callers keep their initial/icon styles.
 */

import { Camera, Loader2, X } from 'lucide-react';
import { useCallback, useId, useRef, useState } from 'react';

import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import type { StringKey } from '@/i18n';
import { t } from '@/i18n';
import type { AvatarResizeErrorCode } from '@/lib/avatar/resize';
import { AvatarResizeError,fileToAvatarDataUri } from '@/lib/avatar/resize';
import { cn } from '@/lib/utils';

/** Error code → i18n key (user-facing texts live in the dictionary). */
const AVATAR_ERROR_KEYS: Record<AvatarResizeErrorCode, StringKey> = {
  'unsupported-type': 'errors.avatar.unsupportedType',
  'not-an-image': 'errors.avatar.notAnImage',
  'too-large': 'errors.avatar.tooLarge',
  'encode-failed': 'errors.avatar.processingFailed',
};

interface AvatarFieldProps {
  /** Current avatar value: data-URI, legacy URL, null or undefined. */
  value?: string | null | undefined;
  /** Fallback content when no avatar is set (initials / icon). */
  fallback: React.ReactNode;
  /** Alt text for the avatar image. */
  alt: string;
  /** Fired with the new data-URI, or null on remove. */
  onChange: (dataUri: string | null) => void;
  disabled?: boolean;
  /** Tailwind size classes for the Avatar root, e.g. "h-16 w-16". */
  className?: string;
}

export function AvatarField({
  value,
  fallback,
  alt,
  onChange,
  disabled = false,
  className,
}: AvatarFieldProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputId = useId();

  const handleFile = useCallback(
    async (file: File | undefined) => {
      if (!file) return;
      setError(null);
      setIsProcessing(true);
      try {
        const result = await fileToAvatarDataUri(file);
        onChange(result.dataUri);
      } catch (err) {
        if (err instanceof AvatarResizeError) {
          setError(t(AVATAR_ERROR_KEYS[err.code]));
        } else {
          setError(t('errors.avatar.processingFailed'));
        }
      } finally {
        setIsProcessing(false);
        // Allow re-picking the same file after a failure.
        if (inputRef.current) inputRef.current.value = '';
      }
    },
    [onChange],
  );

  const openPicker = useCallback(() => {
    if (!disabled && !isProcessing) {
      inputRef.current?.click();
    }
  }, [disabled, isProcessing]);

  return (
    <div className="flex flex-col items-center gap-2">
      <div className="group relative">
        <Avatar className={cn('cursor-pointer', className)}>
          {value ? (
            <AvatarImage src={value} alt={alt} />
          ) : (
            <AvatarFallback>{fallback}</AvatarFallback>
          )}
        </Avatar>

        {/* Edit overlay — visible on hover/focus, always on touch */}
        <button
          type="button"
          onClick={openPicker}
          disabled={disabled || isProcessing}
          aria-label={t('avatar.change')}
          className="absolute inset-0 rounded-full bg-black/45 text-white opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100 disabled:cursor-not-allowed flex items-center justify-center"
        >
          {isProcessing ? (
            <Loader2 className="h-5 w-5 animate-spin" aria-label={t('avatar.processing')} />
          ) : (
            <Camera className="h-5 w-5" />
          )}
        </button>

        {/* Remove — only when an avatar is set */}
        {value && !disabled && (
          <button
            type="button"
            onClick={() => onChange(null)}
            aria-label={t('avatar.remove')}
            className="absolute -right-1 -top-1 flex h-6 w-6 items-center justify-center rounded-full border bg-background text-muted-foreground shadow-sm transition-colors hover:text-destructive focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      <label
        htmlFor={inputId}
        className="text-xs font-medium text-primary cursor-pointer hover:underline"
      >
        {t('avatar.change')}
      </label>

      <input
        ref={inputRef}
        id={inputId}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        className="sr-only"
        disabled={disabled || isProcessing}
        onChange={(e) => {
          void handleFile(e.target.files?.[0]);
        }}
      />

      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
