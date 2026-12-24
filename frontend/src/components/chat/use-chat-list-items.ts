/**
 * Chronological list-item construction for the virtualized message
 * list: date separators, avatar/name grouping (60s windows) and
 * sender resolution (participants first, batch-resolved names as
 * fallback). Also surfaces pinned messages for the Telegram-style
 * banner. Extracted from ChatMessages.tsx (RULES.md §1.11); logic
 * preserved verbatim.
 */

import { useMemo } from 'react';

import { localDayKey } from '@/lib/datetime';
import type { Chat, Message, User } from '@/types';

import type { ChatMessageItem } from './chat-message-utils';

export interface UseChatListItemsParams {
  allMessages: Message[] | undefined;
  chat: Chat | null | undefined;
  chatType: string | undefined;
  currentUser: { id: string } | null | undefined;
  resolvedSenderNames: Map<string, string>;
}

export function useChatListItems({
  allMessages,
  chat,
  chatType,
  currentUser,
  resolvedSenderNames,
}: UseChatListItemsParams) {
   const listItems = useMemo<ChatMessageItem[]>(() => {
     if (!allMessages || allMessages.length === 0) {
       return [];
     }

     // Sort by creation time (chronological). Pinned messages stay in
     // their chronological position — they are surfaced via the pinned
     // banner above the message list (Telegram-style) instead of being
     // ripped out of the conversation flow.
     const sorted = [...allMessages].sort((a, b) =>
       new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
     );

     const items: ChatMessageItem[] = [];
     let currentDate = '';

     for (let i = 0; i < sorted.length; i++) {
       const message = sorted[i]!;
       // Ключ дня — в поясе ПРОСМОТРА (§6.4): группировка и рендер
       // сепаратора живут в одной зоне, перелёт не расщепляет ленту.
       const date = localDayKey(message.createdAt);

       if (date !== currentDate) {
         currentDate = date;
         // date-поле — ISO-метка первого сообщения дня: форматтер
         // ленты сам решает, «Сегодня» это или «19 сентября».
         items.push({ type: 'separator', id: `sep-${date}`, date: message.createdAt });
       }

       const prevMessage = i > 0 ? sorted[i - 1] : null;
       const nextMessage = i < sorted.length - 1 ? sorted[i + 1] : null;
       const isSameSenderAsPrev = prevMessage && prevMessage.senderId === message.senderId;
       const isSameSenderAsNext = nextMessage && nextMessage.senderId === message.senderId;
       const timeDiff = prevMessage
         ? new Date(message.createdAt).getTime() - new Date(prevMessage.createdAt).getTime()
         : Infinity;

        let showAvatar = false;
        let showName = false;
        let senderUser: User | undefined;

        // Find sender from participants first (works for both group and private chats)
        senderUser = chat?.participants.find(p => p.id === message.senderId);

         // If not found in participants, try to use resolved name from batch resolution
         if (!senderUser) {
           const resolvedName = resolvedSenderNames.get(message.senderId);
           if (resolvedName) {
             senderUser = {
               id: message.senderId,
               username: resolvedName,
               displayName: resolvedName,
             };
           }
         }

        if (chatType === 'group') {
          showAvatar = !isSameSenderAsNext || (nextMessage && new Date(nextMessage.createdAt).getTime() - new Date(message.createdAt).getTime() >= 60000);
          showName = !isSameSenderAsPrev || timeDiff >= 60000;
        }

        items.push({
          type: 'message',
          id: message.id,
          message: {
            ...message,
            sender: senderUser,
          },
          showAvatar,
          showName,
          sender: senderUser,
          alignWithAvatar: chatType === 'group' && !showAvatar && message.senderId !== currentUser?.id,
        });
     }

      return items;
    }, [allMessages, chatType, chat?.participants, currentUser?.id, resolvedSenderNames]);

  // Pinned messages stay in the chronological flow; the latest one is
  // surfaced in a Telegram-style banner above the message list.
  const pinnedMessages = useMemo(() => {
    return listItems.filter(item => item.type === 'message' && item.message?.isPinned);
  }, [listItems]);
  const lastPinnedItem = pinnedMessages.length > 0 ? pinnedMessages[pinnedMessages.length - 1] ?? null : null;

  return { listItems, lastPinnedItem, pinnedCount: pinnedMessages.length };
}
