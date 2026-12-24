/**
 * Updates the chats list in context with the last message produced by a
 * file send. Extracted from FileSendDialog.tsx (RULES.md §1.11).
 */

import { useCallback } from 'react';

import { useAuth, useChat } from '@/contexts';
import type { Attachment } from '@/types';

export interface SentMessageLike {
  id: string;
  content: string | null;
  attachments?: { id: string; type: string; fileName: string; size: number; mimeType: string; contentHash: string; url?: string | undefined; data?: string | undefined }[];
}

export function useUpdateChatLastMessage() {
  const { user } = useAuth();
  const { setChats } = useChat();

  return useCallback((chatId: string, message: SentMessageLike) => {
    // Determine message type from attachments
    let messageType: 'TEXT' | 'IMAGE' | 'FILE' | 'AUDIO' | 'VIDEO' | 'SYSTEM' = 'TEXT';
    let convertedAttachments: Attachment[] | undefined;

    if (message.attachments && message.attachments.length > 0) {
      const attachmentType = message.attachments[0]!.type as 'image' | 'video' | 'audio' | 'voice' | 'file';
      if (attachmentType === 'image') messageType = 'IMAGE';
      else if (attachmentType === 'video') messageType = 'VIDEO';
      else if (attachmentType === 'audio' || attachmentType === 'voice') messageType = 'AUDIO';
      else if (attachmentType === 'file') messageType = 'FILE';

      // Convert to Attachment type
      convertedAttachments = message.attachments.map(att => ({
        id: att.id,
        type: attachmentType,
        fileName: att.fileName,
        size: att.size,
        mimeType: att.mimeType,
        contentHash: att.contentHash,
        data: att.data,
      }));
    }

    setChats(prev => prev.map(c => {
      if (c.id === chatId) {
        return {
          ...c,
          lastMessage: {
            id: message.id,
            content: message.content,
            senderId: user?.id || '',
            chatId,
            type: messageType,
            attachments: convertedAttachments,
            createdAt: new Date().toISOString(),
            timestamp: new Date().toISOString(),
          },
          updatedAt: new Date().toISOString(),
        };
      }
      return c;
    }));
  }, [setChats, user?.id]);
}
