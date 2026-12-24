/**
 * Shared helpers for attachment rendering. Extracted from
 * MessageAttachment.tsx (RULES.md §1.11).
 */

import { File, FileText, Image, Music, Video } from 'lucide-react';

export function uint8ArrayToBlob(data: Uint8Array, mimeType: string): Blob {
  const arrayBuffer = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
  return new Blob([arrayBuffer as ArrayBuffer], { type: mimeType });
}

// Get icon based on attachment type
export function getAttachmentIcon(type: string) {
  switch (type) {
    case 'image':
      return Image;
    case 'video':
      return Video;
    case 'audio':
      return Music;
    case 'file':
      return FileText;
    default:
      return File;
  }
}

