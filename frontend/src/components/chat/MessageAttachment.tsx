/**
 * MessageAttachment - Component for displaying attachments in messages
 * Handles images, videos, audio, and files with decryption support.
 *
 * Decomposed (RULES.md §1.11) into per-media modules (AttachmentImage,
 * AttachmentVideo, AttachmentVideoNote, AttachmentAudio, AttachmentFile)
 * + attachment-utils; this module keeps the dispatcher, the list and the
 * stable import surface.
 */

import { VIDEO_NOTE_RECORDING_PREFIX } from '@/lib/media';
import { cn } from '@/lib/utils';
import type { Attachment } from '@/types';

import { AudioAttachment } from './AttachmentAudio';
import { FileAttachment } from './AttachmentFile';
import { ImageAttachment } from './AttachmentImage';
import { VideoAttachment, VideoMessageAttachment } from './AttachmentVideo';
import { VideoNoteAttachment } from './AttachmentVideoNote';
import { VoiceAttachment } from './AttachmentVoice';

export interface MessageAttachmentProps {
  attachment: Attachment;
  decryptedData?: Uint8Array | null | undefined;
  isDecrypting?: boolean | undefined;
  decryptError?: string | undefined;
  className?: string | undefined;
  onClick?: (() => void) | undefined;
}

export function MessageAttachment(props: MessageAttachmentProps) {
  const { attachment } = props;

  switch (attachment.type) {
    case 'image':
      return <ImageAttachment {...props} />;
    case 'video':
      // Video messages (recorded in-app) vs video files (uploaded)
      // Heuristic: if fileName starts with "video-" and no separate caption,
      // treat as a compact video message (autoplay, loop, no controls bar).
      // Otherwise, full video player with download.
      // Кружок (round video note): canonical wire prefix `videonote-`
      // (review #27 F-D, accepted) — round bubble, tap-to-play, ring.
      if (attachment.fileName?.startsWith(VIDEO_NOTE_RECORDING_PREFIX)) {
        return <VideoNoteAttachment {...props} />;
      }
      if (attachment.fileName?.startsWith('video-')) {
        return <VideoMessageAttachment {...props} />;
      }
      return <VideoAttachment {...props} />;
    case 'audio':
      return <AudioAttachment {...props} />;
    case 'voice':
      return <VoiceAttachment {...props} />;
    case 'file':
    default:
      return <FileAttachment {...props} />;
  }
}


interface MessageAttachmentsProps {
  attachments: Attachment[];
  /** Map of contentHash to decrypted data (Stage 5.3.4 deduplication) */
  decryptedData?: Map<string, Uint8Array> | undefined;
  /** Set of attachment IDs currently being decrypted */
  decryptingAttachments?: Set<string> | undefined;
  /** Map of attachment ID to error message */
  decryptErrors?: Map<string, string> | undefined;
  className?: string | undefined;
  /**
   * Callback when an image is clicked - opens the global gallery
   */
  onImageClick?: ((attachment: Attachment) => void) | undefined;
  /**
   * When true, uses contentHash for lookup instead of attachment ID.
   * This enables deduplication - same file content is reused across messages.
   */
  useContentHash?: boolean;
}

export function MessageAttachments({
  attachments,
  decryptedData,
  decryptingAttachments,
  decryptErrors,
  className,
  onImageClick,
  useContentHash = true,
}: MessageAttachmentsProps) {
  if (!attachments || attachments.length === 0) return null;

  return (
    <div className={cn('space-y-2', className)}>
      {attachments.map((attachment) => {
        const lookupKey = useContentHash && attachment.contentHash
          ? attachment.contentHash
          : attachment.id;

        return (
          <MessageAttachment
            key={attachment.id}
            attachment={attachment}
            decryptedData={decryptedData?.get(lookupKey)}
            isDecrypting={decryptingAttachments?.has(attachment.id)}
            decryptError={decryptErrors?.get(attachment.id)}
            onClick={attachment.type === 'image' && onImageClick
              ? () => onImageClick(attachment)
              : undefined
            }
          />
        );
      })}
    </div>
  );
}

export default MessageAttachment;
