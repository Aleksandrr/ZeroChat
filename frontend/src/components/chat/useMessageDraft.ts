/**
 * Draft/typing/submit handling for the message input: typing indicator
 * (debounced WS + cross-tab broadcast), Enter-to-send, auto-resize and the
 * form submit flow (text send, reply metadata, favorites vs regular).
 * Extracted from MessageInput.tsx (RULES.md §1.11).
 */

import { useCallback, useEffect, useRef } from 'react';
import type { UseFormHandleSubmit } from 'react-hook-form';

import { type MessageInput as MessageInputType } from '@/lib/validation';
import type { Chat } from '@/types';

export interface ReplyToState {
  messageId: string;
  chatId: string;
  senderName: string;
  content: string;
  originalSenderId?: string | undefined;
  /** Цитируемый фрагмент выделенного текста (undefined = ответ на всё сообщение). */
  quotedText?: string | undefined;
}

/** Matches the ChatContext wrappers verbatim (content first, chat optional). */
type SendMessageFn = (
  content: string,
  chatOrChatId?: Chat | string,
  replyTo?: string,
  metadata?: Record<string, unknown>
) => Promise<void>;

export interface UseMessageDraftParams {
  chatId: string;
  chatType: string | undefined;
  user: { id: string } | null | undefined;
  replyTo: ReplyToState | null;
  setReplyTo: (reply: ReplyToState | null) => void;
  sendTyping: (chatId: string, isTyping: boolean) => void;
  broadcastTypingStart: (chatId: string, userId: string) => void;
  broadcastTypingStop: (chatId: string, userId: string) => void;
  message: string;
  setValue: (name: 'content', value: string) => void;
  reset: (values: { content: string }) => void;
  clearDraft: (chatId: string) => void;
  setDraft: (chatId: string, content: string) => void;
  isSubmitting: boolean;
  sendMessage: SendMessageFn;
  sendFavoritesMessage: SendMessageFn;
  handleSubmit: UseFormHandleSubmit<{ content: string }>;
  textareaElementRef: React.RefObject<HTMLTextAreaElement | null>;
}

export function useMessageDraft({
  chatId,
  chatType,
  user,
  replyTo,
  setReplyTo,
  sendTyping,
  broadcastTypingStart,
  broadcastTypingStop,
  message,
  setValue,
  reset,
  clearDraft,
  setDraft,
  isSubmitting,
  sendMessage,
  sendFavoritesMessage,
  handleSubmit,
  textareaElementRef,
}: UseMessageDraftParams) {
  const typingTimeoutRef = useRef<number | null>(null);

  const handleTypingIndicator = useCallback(() => {
    // Clear previous timeout
    if (typingTimeoutRef.current !== null) {
      clearTimeout(typingTimeoutRef.current);
    }

    // Send typing indicator via WebSocket
    sendTyping(chatId, true);

    // Broadcast to other tabs
    if (user?.id) {
      broadcastTypingStart(chatId, user.id);
    }

    // Stop typing after 2 seconds of inactivity
    typingTimeoutRef.current = window.setTimeout(() => {
      sendTyping(chatId, false);
      if (user?.id) {
        broadcastTypingStop(chatId, user.id);
      }
    }, 2000);
  }, [chatId, sendTyping, broadcastTypingStart, broadcastTypingStop, user?.id]);

  // Handle form submission
  const onSubmit = async (data: MessageInputType) => {
    if (!data.content.trim()) return;

    const content = data.content.trim();
    reset({ content: '' });
    clearDraft(chatId);

    // Restore focus after reset
    setTimeout(() => {
      textareaElementRef.current?.focus();
    }, 0);

    try {
      // Build metadata for reply (used for both favorites and regular chats)
      let metadata: Record<string, unknown> | undefined;
      let replyToId: string | undefined;
      if (replyTo) {
        replyToId = replyTo.messageId;
        metadata = {
          replyTo: {
            messageId: replyTo.messageId,
            originalSenderId: replyTo.originalSenderId,
            // Фрагмент цитаты — только при «выделил → ПКМ → Цитировать».
            ...(replyTo.quotedText ? { quotedText: replyTo.quotedText } : {}),
          },
        };
      }

      // Use sendFavoritesMessage for favorites chat, regular sendMessage for others
      if (chatType === 'favorites') {
        await sendFavoritesMessage(content, undefined, replyToId, metadata);
      } else {
        await sendMessage(content, undefined, replyToId, metadata);
      }
      // Clear reply after sending
      setReplyTo(null);
      // Dispatch event to scroll to bottom
      window.dispatchEvent(new CustomEvent('zerochat:message-sent'));
    } catch (error) {
      console.error('Failed to send message:', error);
      // Restore message on failure
      setValue('content', content);
      setDraft(chatId, content);
    }
  };

  // Handle text change
  const handleChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const value = e.target.value;
    setDraft(chatId, value);
    handleTypingIndicator();
  };

  // Handle keyboard
  const handleKeyDown = (e: React.KeyboardEvent) => {
    // Skip Enter handling during IME composition (CJK input methods)
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (message?.trim() && !isSubmitting) {
        void handleSubmit(onSubmit)();
      }
    }
  };

  // Handle blur for typing indicator - stop typing when leaving input
  const handleBlur = () => {
    sendTyping(chatId, false);
  };

  // Cleanup typing timeout
  useEffect(() => {
    return () => {
      if (typingTimeoutRef.current !== null) {
        clearTimeout(typingTimeoutRef.current);
      }
    };
  }, []);

  // Auto-resize textarea: JS подгоняет height под контент (кап 150px —
  // десктопный максимум), а адаптивный предел видимой высоты держит CSS
  // max-h-30 lg:max-h-37.5 на Textarea (план 005 D4).
  const handleTextareaResize = useCallback(() => {
    if (textareaElementRef.current) {
      textareaElementRef.current.style.height = 'auto';
      const newHeight = Math.min(textareaElementRef.current.scrollHeight, 150);
      textareaElementRef.current.style.height = `${newHeight}px`;
    }
  }, [textareaElementRef]);

  return {
    onSubmit,
    handleChange,
    handleKeyDown,
    handleBlur,
    handleTextareaResize,
  };
}
