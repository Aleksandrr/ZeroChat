/**
 * Scheduled-send state for the composer (feature: delayed messages).
 *
 * Extracted from MessageInput.tsx (RULES.md §1.11): the dialog state,
 * the right-click / long-press entry points and the confirm flow
 * (encrypt once → command bus → local 'scheduled' copy → draft cleanup
 * only on success).
 */

import { useCallback, useEffect, useRef, useState } from 'react';

import { useChat } from '@/contexts/ChatContext';
import { t } from '@/i18n';
import type { Chat } from '@/types';

const SCHEDULE_LONG_PRESS_MS = 500;

interface UseScheduleSendParams {
  chatId: string;
  chatType: string | undefined;
  disabled?: boolean | undefined;
  /** Trimmed draft content (watch('content')). */
  message: string | undefined;
  replyTo: {
    messageId: string;
    originalSenderId?: string | undefined;
    quotedText?: string | undefined;
  } | null;
  /** Resets the composer form (React Hook Form reset). */
  reset: (values: { content: string }) => void;
  clearDraft: (chatId: string) => void;
  setReplyTo: (reply: null) => void;
}

export function useScheduleSend({
  chatId,
  chatType,
  disabled,
  message,
  replyTo,
  reset,
  clearDraft,
  setReplyTo,
}: UseScheduleSendParams) {
  const { scheduleMessage, chats, activeChat } = useChat();

  const [scheduleOpen, setScheduleOpen] = useState(false);
  const scheduleLongPressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scheduleLongPressFired = useRef(false);
  // Favorites chat keeps its own send pipeline — scheduling is disabled there.
  const canSchedule = chatType !== 'favorites';

  const openScheduleDialog = useCallback(() => {
    // No isSubmitting guard: the send Button is already disabled while
    // submitting, so its context/touch handlers never fire.
    if (!canSchedule || disabled) return;
    scheduleLongPressFired.current = true;
    setScheduleOpen(true);
  }, [canSchedule, disabled]);

  const clearScheduleLongPress = useCallback(() => {
    if (scheduleLongPressTimer.current) {
      clearTimeout(scheduleLongPressTimer.current);
      scheduleLongPressTimer.current = null;
    }
  }, []);

  // Never leak the long-press timer across unmounts / chat switches.
  useEffect(() => clearScheduleLongPress, [clearScheduleLongPress]);

  /** Spread onto the send Button: ПКМ (desktop) / долгое нажатие (touch). */
  const scheduleEntryHandlers = canSchedule
    ? {
        onContextMenu: (e: React.MouseEvent) => {
          e.preventDefault();
          openScheduleDialog();
        },
        onTouchStart: () => {
          scheduleLongPressFired.current = false;
          clearScheduleLongPress();
          scheduleLongPressTimer.current = setTimeout(openScheduleDialog, SCHEDULE_LONG_PRESS_MS);
        },
        onTouchMove: clearScheduleLongPress,
        onTouchCancel: clearScheduleLongPress,
        onTouchEnd: (e: React.TouchEvent) => {
          clearScheduleLongPress();
          // Long press fired → swallow the following click so the normal
          // submit doesn't double-fire.
          if (scheduleLongPressFired.current) {
            e.preventDefault();
            scheduleLongPressFired.current = false;
          }
        },
      }
    : {};

  // Confirm flow: encrypt the draft ONCE, store the ciphertext envelope on
  // the server with sendAt, keep the local 'scheduled' copy. Cleanup
  // happens only on success — a failure keeps the text in the composer.
  const handleScheduleConfirm = useCallback(
    async (sendAt: number) => {
      const content = (message ?? '').trim();
      if (!content) return;

      const chat: Chat | null =
        activeChat?.id === chatId ? activeChat : (chats.find((c) => c.id === chatId) ?? null);
      if (!chat) throw new Error(t('scheduled.busUnavailable'));

      let metadata: Record<string, unknown> | undefined;
      let replyToId: string | undefined;
      if (replyTo) {
        replyToId = replyTo.messageId;
        metadata = {
          replyTo: {
            messageId: replyTo.messageId,
            originalSenderId: replyTo.originalSenderId,
            ...(replyTo.quotedText ? { quotedText: replyTo.quotedText } : {}),
          },
        };
      }

      await scheduleMessage(content, chat, sendAt, replyToId, metadata);

      reset({ content: '' });
      clearDraft(chatId);
      setReplyTo(null);
      window.dispatchEvent(new CustomEvent('zerochat:message-sent'));
    },
    [message, activeChat, chats, chatId, scheduleMessage, replyTo, reset, clearDraft, setReplyTo],
  );

  return {
    canSchedule,
    scheduleOpen,
    setScheduleOpen,
    scheduleEntryHandlers,
    handleScheduleConfirm,
  };
}
