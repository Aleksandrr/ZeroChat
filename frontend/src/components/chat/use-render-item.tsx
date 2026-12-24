/**
 * Message-list item renderer: date separators (Сегодня/Вчера), reply
 * target resolution (loaded messages first, quoted cache fallback) and
 * the MessageBubble wiring. Extracted from ChatMessages.tsx
 * (RULES.md §1.11); logic preserved verbatim.
 */

import { useCallback } from 'react';

import { formatDaySeparator } from '@/lib/datetime';
import type { Chat, Message } from '@/types';

import { type ChatMessageItem, normalizeMessageId } from './chat-message-utils';
import { MessageBubble } from './MessageBubble';

export interface UseRenderItemParams {
  currentUser: { id: string } | null | undefined;
  allMessages: Message[] | undefined;
  quotedMessagesCache: Map<string, Message>;
  highlightedMessageId: string | null;
  chat: Chat | null | undefined;
  handleImageClick: (clickedAttachment: NonNullable<Message['attachments']>[number]) => void;
  openContactCard: (userId: string) => void;
}

export function useRenderItem({
  currentUser,
  allMessages,
  quotedMessagesCache,
  highlightedMessageId,
  chat,
  handleImageClick,
  openContactCard,
}: UseRenderItemParams) {
  const renderItem = useCallback((item: ChatMessageItem): React.ReactElement | null => {
    if (item.type === 'separator') {
      // Дата — ISO-метка первого сообщения дня (use-chat-list-items);
      // лестница «Сегодня/Вчера/дата с годом» — в поясе просмотра.
      return (
        <div className="flex items-center justify-center my-4">
          <span className="text-xs text-muted-foreground bg-muted/50 px-3 py-1 rounded-full">{formatDaySeparator(item.date || '')}</span>
        </div>
      );
    }

     if (!item.message) return null;
     const message = item.message; // TypeScript now knows this is defined
     const isOwn = message.senderId === currentUser?.id;
     
      // Найти исходное сообщение, на которое отвечают
      // Сначала ищем в allMessages, затем в кэше quotedMessagesCache
      const replyToId = message.replyTo;
      let replyToMessage: Message | null = null;
      if (replyToId) {
        const normalizedReplyToId = normalizeMessageId(String(replyToId));
        // Search in allMessages
        replyToMessage = allMessages?.find(m => normalizeMessageId(m.id) === normalizedReplyToId) || null;
        // If not found, check cache
        if (!replyToMessage) {
          replyToMessage = quotedMessagesCache.get(normalizedReplyToId) || null;
        }
      }

      const isHighlighted = highlightedMessageId === normalizeMessageId(message.id);

             return (
        <div
          className="px-4 py-0.5"
          data-message-id={message.id}
        >
          <MessageBubble
            key={message.id}
            message={message}
            isOwn={isOwn}
            showAvatar={item.showAvatar}
            showName={item.showName}
            name={item.sender?.displayName || item.sender?.username}
            avatar={item.sender?.avatar}
            alignWithAvatar={item.alignWithAvatar}
            replyToMessage={replyToMessage}
            replyToOriginalSenderId={message.replyToOriginalSenderId}
            highlighted={isHighlighted}
            onImageClick={handleImageClick}
            participants={chat?.participants || []}
            onOpenContactCard={openContactCard}
          />
        </div>
      );

     }, [currentUser?.id, allMessages, quotedMessagesCache, highlightedMessageId, chat?.participants, handleImageClick, openContactCard]);

  return renderItem;
}
