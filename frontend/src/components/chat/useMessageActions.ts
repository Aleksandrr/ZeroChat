/**
 * Message action handlers (copy/edit/pin/delete/reply/forward/react) with
 * their editing/deletion state. Extracted from MessageBubble.tsx
 * (RULES.md §1.11).
 */

import { useState } from 'react';

import { useChat } from '@/contexts';
import { useIsMobile } from '@/hooks/use-mobile';
import { useSwipeGesture } from '@/hooks/useSwipeGesture';
import { t } from '@/i18n';
import { toast } from '@/stores/toast-store';
import type { Message } from '@/types';

import { forwardedFrom } from './message-bubble-utils';

export interface UseMessageActionsParams {
  message: Message;
  user: { id: string } | null | undefined;
  displayName?: string | undefined;
  originalAuthorName?: string | undefined;
  replyToMessage?: { id: string; content: string | null; senderId: string } | null | undefined;
}

export function useMessageActions({ message, user, displayName, originalAuthorName, replyToMessage }: UseMessageActionsParams) {
  const { editMessage, pinMessage, unpinMessage, deleteMessage, reactToMessage } = useChat();
  const isMobile = useIsMobile();

  const [isEditing, setIsEditing] = useState(false);
  const [editContent, setEditContent] = useState('');
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteForEveryone, setDeleteForEveryone] = useState(false);

  const handleCopy = () => {
    try {
      if (!message.content) {
        toast.warning(t('messages.copyNothing'));
        return;
      }
      void navigator.clipboard.writeText(message.content);
      toast.success(t('messages.copied'));
    } catch {
      toast.error(t('messages.copyFailed'));
    }
  };

  const handleEdit = () => {
    if (!message) return;
    setEditContent(message.content || '');
    setIsEditing(true);
  };

  const handleSaveEdit = async () => {
    if (!editContent.trim() || editContent.trim() === message.content) {
      setIsEditing(false);
      return;
    }
    try {
      await editMessage(message.id, message.chatId, editContent.trim());
      setIsEditing(false);
    } catch (error) {
      console.error('[MessageBubble] Failed to edit message:', error);
      toast.error(t('messages.editFailed'));
    }
  };

  const handleCancelEdit = () => {
    setIsEditing(false);
    setEditContent('');
  };

  const handlePin = async () => {
    if (!message) return;
    try {
      if (message.isPinned) {
        await unpinMessage(message.id, message.chatId);
      } else {
        await pinMessage(message.id, message.chatId);
      }
    } catch (error) {
      console.error('[MessageBubble] Failed to pin/unpin message:', error);
      toast.error(t('messages.pinFailed'));
    }
  };

  const handleDelete = () => {
    if (!message) return;
    setDeleteForEveryone(false);
    setIsDeleting(true);
  };

  const handleConfirmDelete = async () => {
    if (!message) return;
    try {
      // Модерационное удаление (итерация #56): чужое сообщение доступно
      // к удалению только через модерацию — всегда «для всех»; чекбокс
      // «удалить для всех» показывается только автору (message.senderId).
      const isOwnMessage = message.senderId === user?.id;
      const forEveryone = isOwnMessage ? deleteForEveryone : true;
      await deleteMessage(message.id, message.chatId, forEveryone);
      setIsDeleting(false);
    } catch (error) {
      console.error('[MessageBubble] Failed to delete message:', error);
      toast.error(t('messages.deleteFailed'));
      setIsDeleting(false);
    }
  };

  const dispatchReplyEvent = (content: string, quotedText?: string) => {
    let replySenderName = displayName;
    let replySenderId = message.senderId;

    const fwdMeta = forwardedFrom(message);
    if (fwdMeta) {
      // Use resolved original author name if available, otherwise fallback to senderId
      replySenderName = originalAuthorName || fwdMeta.senderId || '';
      replySenderId = fwdMeta.senderId || message.senderId;
    }

    window.dispatchEvent(new CustomEvent('zerochat:reply-to-message', {
      detail: {
        messageId: message.id,
        chatId: message.chatId,
        senderName: replySenderName,
        content,
        originalSenderId: replySenderId,
        ...(quotedText ? { quotedText } : {}),
      }
    }));
  };

  const handleReply = () => {
    dispatchReplyEvent(message.content);
  };

  /** Цитата только выделенного фрагмента (выделил → ПКМ → Цитировать). */
  const handleQuoteSelection = (fragment: string) => {
    dispatchReplyEvent(fragment, fragment);
    window.getSelection()?.removeAllRanges();
  };

  const handleQuoteClick = () => {
    if (replyToMessage && replyToMessage.id) {
      window.dispatchEvent(new CustomEvent('zerochat:scroll-to-message', {
        detail: {
          messageId: replyToMessage.id,
          chatId: message.chatId
        }
      }));
    }
  };

  const handleQuoteKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      handleQuoteClick();
    }
  };

  const handleForward = () => {
    window.dispatchEvent(new CustomEvent('zerochat:forward-message', {
      detail: {
        messageId: message.id,
        chatId: message.chatId,
        content: message.content,
        attachments: message.attachments,
        senderName: displayName,
        senderId: message.senderId,
        metadata: message.metadata,
      }
    }));
  };

  // Swipe gesture for mobile (handlers returned for the bubble's touch props)
    const { handlers: swipeHandlers } = useSwipeGesture({
    onSwipeLeft: isMobile ? handleReply : undefined,
    onSwipeRight: isMobile ? handleForward : undefined,
    threshold: 100,
  });

  const handleReact = async (emoji: string) => {
    if (!message) return;
    try {
      const existingReaction = message.reactions?.some(r => r.userId === user?.id && r.emoji === emoji);
      const add = !existingReaction;
      await reactToMessage(message.id, message.chatId, emoji, add);
    } catch (error) {
      console.error('[MessageBubble] Failed to react to message:', error);
    }
  };

  return {
    swipeHandlers,
    isEditing,
    setIsEditing,
    editContent,
    setEditContent,
    isDeleting,
    setIsDeleting,
    deleteForEveryone,
    setDeleteForEveryone,
    handleCopy,
    handleEdit,
    handleSaveEdit,
    handleCancelEdit,
    handlePin,
    handleDelete,
    handleConfirmDelete,
    handleReply,
    handleQuoteSelection,
    handleQuoteClick,
    handleQuoteKeyDown,
    handleForward,
    handleReact,
  };
}
