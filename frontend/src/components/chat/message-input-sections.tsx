/**
 * Presentational sections of the message input: quick-files preview,
 * reply quote, attachment/emoji popovers and the live recording
 * previews. Extracted from MessageInput.tsx (RULES.md §1.11).
 */

import {
  File as FileIcon,
  Image,
  Loader2,
  Music,
  Paperclip,
  Reply,
  Send,
  SmilePlus,
  Video,
  X,
} from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import type { FileUploadItem } from '@/hooks/useFileUpload';
import { t, tPlural } from '@/i18n';
import { formatBytes, type SendMode } from '@/lib/media';

import { AttachmentPreviewList } from './AttachmentPreview';
import type { ReplyToState } from './useMessageDraft';

interface QuickFilesPreviewProps {
  files: FileUploadItem[];
  onSend: () => void;
  onRemove: (index: number) => void;
  onCancel: () => void;
  isUploading: boolean;
  isProcessing: boolean;
}

/** «Вложения (N)» block above the textarea for quick-drag attachments. */
export function QuickFilesPreview({
  files,
  onSend,
  onRemove,
  onCancel,
  isUploading,
  isProcessing,
}: QuickFilesPreviewProps) {
  if (files.length === 0) return null;
  const totalSize = files.reduce((acc, f) => acc + f.file.size, 0);

  return (
    <div className="mb-3 p-3 rounded-lg bg-muted/50 border">
      <div className="flex items-center justify-between mb-2">
        <span className="text-sm font-medium">
          {tPlural('composer.attachmentsCount', files.length)}
        </span>
        <span className="text-xs text-muted-foreground">
          {formatBytes(totalSize)}
        </span>
      </div>
      <AttachmentPreviewList items={files} onRemove={onRemove} />
      <div className="flex gap-2 mt-3">
        <Button
          size="sm"
          className="flex-1"
          onClick={onSend}
          disabled={isUploading || isProcessing}
        >
          {isUploading ? (
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          ) : (
            <Send className="h-4 w-4" aria-hidden="true" />
          )}
          {t('composer.sendFiles')}
        </Button>
        <Button
          size="sm"
          variant="outline"
          aria-label={t('composer.cancelRecording')}
          onClick={onCancel}
          disabled={isUploading}
        >
          <X className="h-4 w-4" />
        </Button>
      </div>
    </div>
  );
}

interface ReplyQuoteProps {
  replyTo: ReplyToState;
  onCancel: () => void;
}

/** Quoted message preview shown while composing a reply. */
export function ReplyQuote({ replyTo, onCancel }: ReplyQuoteProps) {
  return (
    <div className="mb-2 p-2 rounded-lg bg-muted/50 border-l-2 border-primary">
      <div className="flex items-center justify-between mb-1">
        <div className="flex items-center gap-2">
          <Reply className="w-3 h-3 text-primary" aria-hidden="true" />
          <span className="text-xs font-medium text-primary">{replyTo.senderName}</span>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-5 w-5"
          aria-label={t('composer.cancelReply')}
          onClick={onCancel}
        >
          <X className="h-3 w-3" />
        </Button>
      </div>
      <p className="text-xs text-muted-foreground line-clamp-2">{replyTo.content}</p>
    </div>
  );
}

interface AttachmentMenuButtonProps {
  disabled: boolean;
  onSelect: (mode: SendMode, accept: string) => void;
}

/** Paperclip popover: Фото / Видео / Аудио / Файл. План 005 D4: тач-таргет
 *  44px < md, 40px ≥ md — CSS-брейкпоинты вместо isMobile-тернарников. */
export function AttachmentMenuButton({ disabled, onSelect }: AttachmentMenuButtonProps) {
  const items: { mode: SendMode; accept: string; icon: React.ReactNode; label: string }[] = [
    { mode: 'photo', accept: 'image/*', icon: <Image className="w-5 h-5" aria-hidden="true" />, label: t('composer.attachPhoto') },
    { mode: 'video', accept: 'video/*', icon: <Video className="w-5 h-5" aria-hidden="true" />, label: t('composer.attachVideo') },
    { mode: 'audio', accept: 'audio/*', icon: <Music className="w-5 h-5" aria-hidden="true" />, label: t('composer.attachAudio') },
    { mode: 'file', accept: '*/*', icon: <FileIcon className="w-5 h-5" aria-hidden="true" />, label: t('composer.attachFile') },
  ];

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={t('composer.attach')}
          className="shrink-0 rounded-full text-muted-foreground h-11 w-11 lg:h-10 lg:w-10"
          disabled={disabled}
        >
          <Paperclip className="h-6 w-6 lg:h-5 lg:w-5" aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" side="top" sideOffset={8} collisionPadding={12} className="w-auto p-2">
        <div className="grid gap-2" role="menu">
          {items.map((item) => (
            <button
              key={item.mode}
              type="button"
              role="menuitem"
              className="flex items-center gap-2 px-3 py-2 text-sm hover:bg-accent rounded-md h-11 w-full focus-visible:outline-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px]"
              onClick={() => onSelect(item.mode, item.accept)}
            >
              {item.icon}
              {item.label}
            </button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}

const EMOJIS = ['😀', '😂', '😊', '😍', '🥰', '🤔', '👍', '👎', '❤️', '🔥', '🎉', '💩', '👀', '🙈', '🙏', '✨', '⭐', '💯', '🤝', '💪'];

interface EmojiPickerButtonProps {
  disabled: boolean;
  onPick: (emoji: string) => void;
}

/** Emoji popover appending the picked emoji to the current draft. */
export function EmojiPickerButton({ disabled, onPick }: EmojiPickerButtonProps) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={t('composer.emoji')}
          className="shrink-0 rounded-full text-muted-foreground h-11 w-11 lg:h-10 lg:w-10"
          disabled={disabled}
        >
          <SmilePlus className="h-6 w-6 lg:h-5 lg:w-5" aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" side="top" sideOffset={8} collisionPadding={12} className="w-64 p-3">
        <div className="grid grid-cols-8 sm:grid-cols-10 gap-2">
          {EMOJIS.map((emoji, index) => (
            <button
              key={index}
              type="button"
              aria-label={emoji}
              className="text-xl p-1 hover:bg-accent rounded-md transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
              onClick={() => onPick(emoji)}
            >
              {emoji}
            </button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}

interface VideoRecordingPreviewProps {
  kind: 'video' | 'videonote';
  videoPreviewRef: React.RefObject<HTMLVideoElement | null>;
  recordingTime: number;
  formatRecordingTime: (seconds: number) => string;
}

/** Live preview while recording a video message or a round «кружок». */
export function VideoRecordingPreview({
  kind,
  videoPreviewRef,
  recordingTime,
  formatRecordingTime,
}: VideoRecordingPreviewProps) {
  if (kind === 'videonote') {
    // Round live preview for кружки — mirrors the sent bubble.
    return (
      <div className="relative flex-1 flex items-center justify-center rounded-2xl bg-destructive/5 border border-destructive/20 min-h-30 lg:min-h-25">
        <div className="relative rounded-full overflow-hidden bg-black border-2 border-destructive/40 w-27.5 h-27.5 lg:w-24 lg:h-24">
          <video
            ref={videoPreviewRef}
            autoPlay
            muted
            playsInline
            className="w-full h-full object-cover"
          />
        </div>
        <div className="absolute top-2 left-2 flex items-center gap-2 bg-black/50 backdrop-blur-sm rounded-full px-3 py-1">
          <div className="w-2.5 h-2.5 rounded-full bg-destructive animate-pulse" />
          <span className="text-xs font-medium text-white">
            {formatRecordingTime(recordingTime)} / 1:00
          </span>
        </div>
      </div>
    );
  }

  // Rectangular video message preview.
  return (
    <div className="flex-1 relative rounded-2xl overflow-hidden bg-black border border-destructive/20 min-h-30 lg:min-h-25">
      <video
        ref={videoPreviewRef}
        autoPlay
        muted
        playsInline
        className="w-full h-full object-cover min-h-30 lg:min-h-25 max-h-50 lg:max-h-45"
      />
      <div className="absolute top-2 left-2 flex items-center gap-2 bg-black/50 backdrop-blur-sm rounded-full px-3 py-1">
        <div className="w-2.5 h-2.5 rounded-full bg-destructive animate-pulse" />
        <span className="text-xs font-medium text-white">
          {formatRecordingTime(recordingTime)} / 1:00
        </span>
      </div>
    </div>
  );
}

interface VoiceRecordingPreviewProps {
  recordingTime: number;
  formatRecordingTime: (seconds: number) => string;
}

/** Timer strip shown while recording a voice message. */
export function VoiceRecordingPreview({ recordingTime, formatRecordingTime }: VoiceRecordingPreviewProps) {
  return (
    <div
      className="flex-1 flex items-center gap-2 px-4 py-3 rounded-2xl bg-destructive/10 border border-destructive/20"
      role="status"
      aria-label={t('composer.mode.voiceRecording')}
    >
      <div className="w-3 h-3 rounded-full bg-destructive animate-pulse" />
      <span className="text-sm font-medium text-destructive">
        {formatRecordingTime(recordingTime)}
      </span>
      <span className="text-xs text-muted-foreground ml-auto">
        {t('composer.recordingHint')}
      </span>
    </div>
  );
}
