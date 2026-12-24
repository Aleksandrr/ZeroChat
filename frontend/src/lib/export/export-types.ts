/**
 * Shared shapes of the chat-export archive (client-side export, #62).
 * Kept separate so chat-export.ts and export-html.ts agree on one wire
 * format without import cycles.
 */

export interface ChatExportManifest {
  format: 'zerochat-chat-export';
  version: 1;
  generatedAt: string;
  chat: {
    id: string;
    name: string;
    type: string;
    isGroup: boolean;
    description: string | null;
    participants: {
      id: string;
      username: string;
      displayName: string | null;
    }[];
  };
  counters: {
    messages: number;
    mediaFiles: number;
    skippedMedia: number;
  };
}

/** Viewer-side projection of one exported message (index.html embeds it). */
export interface ExportMessageView {
  id: string;
  senderId: string;
  senderName: string;
  timestamp: number;
  time: string;
  content: string;
  type: string | undefined;
  status: string;
  isEdited: boolean;
  isPinned: boolean;
  replyTo: string | undefined;
  attachments: {
    id: string;
    type: string;
    fileName: string;
    mimeType: string;
    /** Archive-internal path (`media/...`) — null when unresolvable. */
    path: string | null;
  }[];
}
