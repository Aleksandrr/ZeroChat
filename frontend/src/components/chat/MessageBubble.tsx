import { Forward } from 'lucide-react';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger
} from '@/components/ui/context-menu';
import { useAuth } from '@/contexts/AuthContext';
import { useChat } from '@/contexts/ChatContext';
import { useIsMobile } from '@/hooks/use-mobile';
import { useLongPress } from '@/hooks/useLongPress';
import { t } from '@/i18n';
import { resolveDisplayName } from '@/lib/contacts/contacts-utils';
import { isCallKeyEventMessage } from '@/lib/livekit/e2ee-keys';
import { cn } from '@/lib/utils';
import { fileLogger } from '@/lib/utils/file-logger';
import { readScheduledAt } from '@/services/scheduled-messages';
import type { Attachment, Message, User } from '@/types';

import { MessageAttachments } from './MessageAttachment';
import { QuotePreview } from './QuotePreview';
import { getMessageSelectionText } from './selection-quote';

interface MessageBubbleProps {
  message: Message;
  isOwn: boolean;
  showAvatar?: boolean | undefined;
  showName?: boolean | undefined;
  name?: string | undefined;
  avatar?: string | undefined;
  alignWithAvatar?: boolean | undefined;
  decryptedData?: Map<string, Uint8Array> | undefined;
  decryptingAttachments?: Set<string> | undefined;
  decryptErrors?: Map<string, string> | undefined;
  replyToMessage?: Message | null | undefined;
  replyToOriginalSenderId?: string | null | undefined;
  highlighted?: boolean | undefined;
  onImageClick?: ((attachment: Attachment) => void) | undefined;
  participants?: User[] | undefined; // List of chat participants for reaction name resolution
  onOpenContactCard?: ((userId: string) => void) | undefined;
}

import { MessageBubbleMeta } from './message-bubble-meta';
import {
  ANIMATION_WINDOW_MS,
  canModerateDelete,
  forwardedFrom,
  normalizeMessageStatus,
} from './message-bubble-utils';
import { MessageBubbleActions } from './MessageBubbleActions';
import { MessageBubbleSystem } from './MessageBubbleSystem';
import { MessageDeleteConfirm } from './MessageDeleteConfirm';
import { ScheduledFooter } from './scheduled-badges';
import { useMessageActions } from './useMessageActions';
export const MessageBubble = memo(function MessageBubble({
  message,
  isOwn,
  showAvatar = true,
  showName = false,
  name,
  avatar,
  alignWithAvatar = false,
  decryptedData,
  decryptingAttachments,
  decryptErrors,
  replyToMessage,
  highlighted = false,
  onImageClick,
  participants,
  onOpenContactCard,
}: MessageBubbleProps) {
  const { user } = useAuth();

  const isMobile = useIsMobile();

  // Inline edit mode state

  // Long press for mobile context menu
  const [, setContextMenuOpen] = useState(false);
  const { handlers: longPressHandlers } = useLongPress({
    onLongPress: () => {
      if (isMobile) {
        setContextMenuOpen(true);
      }
    },
    delay: 500,
  });

  // Scheduled (delayed) message: badge + cancel while still pending.
  const { cancelScheduledMessage } = useChat();
  const isScheduled = isOwn && normalizeMessageStatus(message.status) === 'scheduled';
  const scheduledAtMs = useMemo(() => readScheduledAt(message), [message]);
  const [isCancellingSchedule, setIsCancellingSchedule] = useState(false);
  const handleCancelSchedule = useCallback(() => {
    if (isCancellingSchedule) return;
    setIsCancellingSchedule(true);
    cancelScheduledMessage(message.chatId, message.id)
      .catch((error: unknown) => {
        console.error('[MessageBubble] cancel scheduled failed:', error);
      })
      .finally(() => setIsCancellingSchedule(false));
  }, [cancelScheduledMessage, isCancellingSchedule, message.chatId, message.id]);

  // Map userId to display name for reactions
  const participantNames = useMemo(() => {
    if (!participants || participants.length === 0) {
      return new Map<string, string>();
    }
    const map = new Map<string, string>();
    for (const p of participants) {
      const name = p.displayName || p.username || p.id;
      map.set(p.id, name);
    }
    return map;
  }, [participants]);

  // Модерация (итерация #56): право удалять ЧУЖИЕ сообщения — вычисление
  // вынесено в message-bubble-utils.canModerateDelete (§1.11).
  const canModerate = canModerateDelete(participants, user?.id, message.senderId);

  useEffect(() => {
    if (message.replyTo && !replyToMessage && process.env.NODE_ENV === 'development') {
      // Reply not found - debug info available in dev mode
    }
  }, [message.id, message.replyTo, replyToMessage]);

   const [displayName, setDisplayName] = useState<string>(name || 'Unknown');
   const [originalAuthorName, setOriginalAuthorName] = useState<string>(
     forwardedFrom(message)?.senderName || forwardedFrom(message)?.senderId || ''
   );
  const {
    isEditing,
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
    swipeHandlers,
  } = useMessageActions({ message, user, displayName, originalAuthorName, replyToMessage });

  // Цитата выделенного фрагмента: выделение читается в момент открытия
  // контекстного меню (браузер сохраняет его при ПКМ по выделению).
  const [quotedSelection, setQuotedSelection] = useState<string | null>(null);
  const bubbleRef = useRef<HTMLDivElement | null>(null);
  const handleContextMenuOpenChange = useCallback((open: boolean) => {
    setQuotedSelection(open ? getMessageSelectionText(bubbleRef.current) : null);
  }, []);

  // Фрагмент цитаты из метаданных ответа (для отображения у получателя).
  const quotedReplyText = useMemo(() => {
    const meta = message.metadata as { replyTo?: { quotedText?: unknown } } | undefined;
    return typeof meta?.replyTo?.quotedText === 'string' ? meta.replyTo.quotedText : null;
  }, [message.metadata]);

   // Resolve display name for the sender (forwarder)
   useEffect(() => {
     let mounted = true;
     async function resolve() {
       // Always resolve sender's name with isForwarded=false because we're resolving
       // the person who sent this message to the chat (the forwarder), not the original
       // author of forwarded content. The original author's name should be in forwardedFrom.senderName.
       const resolved = await resolveDisplayName(message.senderId, message.chatId, false);
       if (mounted) setDisplayName(resolved);
     }
     void resolve();
     return () => { mounted = false; };
   }, [message.senderId, message.chatId, name]);

  // Resolve original author name if missing in forwardedFrom
  useEffect(() => {
    const forwarded = forwardedFrom(message);
    if (!forwarded) return;

    // If senderName already present, use it
    if (forwarded.senderName) {
      setOriginalAuthorName(forwarded.senderName);
      return;
    }

    // Try to find in participants first (original author might be in the current chat)
    const authorInParticipants = participants?.find(p => p.id === forwarded.senderId);
    const fallbackId = forwarded.senderId ?? '';
    if (authorInParticipants) {
      setOriginalAuthorName(authorInParticipants.displayName || authorInParticipants.username || fallbackId);
      return;
    }

    // Resolve name from server (isForwarded=true to skip contacts/cache for original author)
    let mounted = true;
    async function resolve() {
      const resolved = await resolveDisplayName(fallbackId, message.chatId, true);
      if (mounted) setOriginalAuthorName(resolved || fallbackId);
    }
    void resolve();
    return () => { mounted = false; };
    // Deps are intentionally narrow: `message` identity changes on every
    // status/optimistic update, which would re-run this effect and re-resolve
    // names; only forwardedFrom / chatId / participants actually affect the
    // result.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [message.metadata?.forwardedFrom, message.chatId, participants]);

  const shouldAnimate = useMemo(() => {
    const messageTime = new Date(message.createdAt).getTime();
    const currentTime = Date.now();
    const timeDiff = currentTime - messageTime;
    return timeDiff < ANIMATION_WINDOW_MS;
  }, [message.createdAt]);

  // Группируем реакции для отображения
  const groupedReactions = useMemo(() => {
    if (!message.reactions || message.reactions.length === 0) {
      return new Map<string, { count: number; users: string[] }>();
    }
    const map = new Map<string, { count: number; users: string[] }>();
    for (const r of message.reactions) {
      const existing = map.get(r.emoji);
      if (existing) {
        map.set(r.emoji, { count: existing.count + 1, users: [...existing.users, r.userId] });
      } else {
        map.set(r.emoji, { count: 1, users: [r.userId] });
      }
    }
    return map;
  }, [message.reactions]);

  useEffect(() => {
    if (message.attachments && message.attachments.length > 0) {
      fileLogger.logMessageDisplayed(message.id, message.attachments.length);
    }
  }, [message.id, message.attachments]);

  // ===== E2EE CALL-KEY TRANSPORT ARTIFACT (iter58) =====
  // call_key messages are machine-to-machine payloads (the E2EE room key
  // riding the encrypted chat channel — lib/livekit/call-key-transport.ts).
  // They stay in stored history (the late-join key scan reads them) but
  // must never render as a chat bubble.
  if (isCallKeyEventMessage(message)) {
    return null;
  }

  // ===== SYSTEM MESSAGE =====
  if (message.type === 'SYSTEM') {
    return (
      <MessageBubbleSystem
        message={message}
        isOwn={isOwn}
        showAvatar={showAvatar}
        showName={showName}
        highlighted={highlighted}
        user={user}
        groupedReactions={groupedReactions}
        participantNames={participantNames}
        onReact={(emoji) => { void handleReact(emoji); }}
        onReply={handleReply}
        onCopy={handleCopy}
        onForward={handleForward}
        onPin={handlePin}
        onDelete={handleDelete}
        onEdit={handleEdit}
      />
    );
  }

  // ===== REGULAR MESSAGE =====
  return (
    <div
      className={cn(
        'w-full',
        highlighted && 'bg-primary/10 transition-colors duration-500'
      )}
      {...(isMobile ? { ...swipeHandlers, ...longPressHandlers } : {})}
    >
      <div
        className={cn(
          'flex w-full mb-2 items-end',
          isOwn ? 'justify-end' : 'justify-start',
          shouldAnimate && 'animate-message'
        )}
      >
         {/* Avatar / placeholder area */}
         {!isOwn && (showAvatar || alignWithAvatar) && (
           <div className="flex-shrink-0 mr-2 w-8">
             {showAvatar ? (
               <button
                 type="button"
                 onClick={() => onOpenContactCard?.(message.senderId)}
                 className={cn(
                   "w-8 h-8 rounded-full overflow-hidden p-0 border-0 bg-transparent cursor-pointer",
                   onOpenContactCard && "hover:ring-2 hover:ring-primary/50 transition-all"
                 )}
                 title={t('access.openProfile', { name: displayName })}
               >
                 {avatar ? (
                   <img src={avatar} alt={displayName} className="w-full h-full object-cover" />
                 ) : (
                   <div className="w-full h-full rounded-full bg-muted flex items-center justify-center">
                     <span className="text-xs font-medium">
                       {displayName?.charAt(0).toUpperCase() || '?'}
                     </span>
                   </div>
                 )}
               </button>
             ) : (
               <div className="w-8 h-8 invisible" />
             )}
           </div>
         )}

        <div className={cn('flex flex-col', isOwn ? 'items-end' : 'items-start')}>
          {/* Bubble */}
          <div className="relative" ref={bubbleRef}>
            <ContextMenu onOpenChange={handleContextMenuOpenChange}>
              <ContextMenuTrigger>
                <div
                  className={cn(
                    'chat-bubble cursor-context-menu',
                    'w-fit break-words',
                    'max-w-[85vw] lg:max-w-md',
                    'px-2 py-1',
                    'pr-14 pb-1',
                    isOwn ? 'chat-bubble-own' : 'chat-bubble-other'
                  )}
                >
                  {/* Имя отправителя внутри бабла (только для чужих) */}
                  {!isOwn && showName && displayName && (
                    <button
                      type="button"
                      onClick={() => onOpenContactCard?.(message.senderId)}
                      className={cn(
                        "text-xs font-semibold text-primary mb-1 text-left hover:underline",
                        onOpenContactCard && "cursor-pointer"
                      )}
                      title={t('access.openProfile', { name: displayName })}
                    >
                      {displayName}
                    </button>
                  )}

                  {/* Forward indicator - only show if original sender is different from current sender */}
                  {forwardedFrom(message)?.senderId && forwardedFrom(message)?.senderId !== message.senderId && (
                    <div className={cn("flex items-center gap-1 text-xs mb-1", isOwn ? "text-primary-foreground/80" : "text-foreground/80")}>
                      <Forward className="w-3 h-3" />
                      <span>{t('message.forwardedFrom')}</span>
                      <span className="font-medium text-inherit">
                        {originalAuthorName}
                      </span>
                    </div>
                  )}

                  {/* Reply quote */}
                  {replyToMessage && (
                    <QuotePreview
                      message={replyToMessage}
                      isOwn={isOwn}
                      quotedText={quotedReplyText}
                      decryptedData={decryptedData}
                      decryptingAttachments={decryptingAttachments}
                      decryptErrors={decryptErrors}
                      onClick={handleQuoteClick}
                      onKeyDown={handleQuoteKeyDown}
                    />
                  )}

                  {/* Attachments */}
                  {message.attachments && message.attachments.length > 0 && (
                    <MessageAttachments
                      attachments={message.attachments}
                      decryptedData={decryptedData}
                      decryptingAttachments={decryptingAttachments}
                      decryptErrors={decryptErrors}
                      onImageClick={onImageClick}
                    />
                  )}

                  {/* Text content (caption) — inline edit mode or display */}
                  {isEditing ? (
                    <div className="flex flex-col gap-2">
                      <textarea
                        value={editContent}
                        onChange={(e) => setEditContent(e.target.value)}
                        className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm resize-none focus:outline-none focus:ring-2 focus:ring-primary"
                        rows={3}
                        // eslint-disable-next-line jsx-a11y/no-autofocus -- режим правки сообщения: фокус в textarea сразу (Enter=сохранить, Esc=отмена)
                        autoFocus
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void handleSaveEdit(); }
                          if (e.key === 'Escape') handleCancelEdit();
                        }}
                      />
                      <div className="flex gap-2 justify-end">
                        <Button variant="ghost" size="sm" onClick={handleCancelEdit}>{t('common.cancel')}</Button>
                        <Button variant="default" size="sm" onClick={() => void handleSaveEdit()}>{t('common.save')}</Button>
                      </div>
                    </div>
                  ) : message.content ? (
                    <p className={cn('whitespace-pre-wrap break-words', message.attachments?.length ? 'mt-2' : '')}>
                      {message.content}
                    </p>
                  ) : message.type === 'TEXT' && !message.attachments?.length ? (
                    <p className={cn('whitespace-pre-wrap break-words text-muted-foreground italic', message.attachments?.length ? 'mt-2' : '')}>
                      {t('message.emptyPlaceholder')}
                    </p>
                  ) : null}

                  {/* Delete confirmation dialog (inline, §1.11 extract) */}
                  {isDeleting && (
                    <MessageDeleteConfirm
                      isOwn={message.senderId === user?.id}
                      deleteForEveryone={deleteForEveryone}
                      setDeleteForEveryone={setDeleteForEveryone}
                      onCancel={() => setIsDeleting(false)}
                      onConfirm={() => void handleConfirmDelete()}
                    />
                  )}

                  {/* Legacy type indicator */}
                  {message.type !== 'TEXT' && (!message.attachments || message.attachments.length === 0) && !message.content && (
                    <p className="italic text-muted-foreground">{t('message.attachmentType', { type: message.type })}</p>
                  )}

                  {/* Метаданные (время, пин, статус, редактирование) */}
                  <MessageBubbleMeta
                    message={message}
                    isOwn={isOwn}
                    isScheduled={isScheduled}
                    scheduledAtMs={scheduledAtMs}
                  />

                  {/* Отложенная отправка: строка с временем + отмена (только
                      автору, только пока статус scheduled) */}
                  {isScheduled && scheduledAtMs !== null && (
                    <ScheduledFooter
                      scheduledAtMs={scheduledAtMs}
                      isCancelling={isCancellingSchedule}
                      onCancel={handleCancelSchedule}
                    />
                  )}
                </div>
              </ContextMenuTrigger>

              <ContextMenuContent className="p-0 bg-transparent border-none shadow-none">
                <MessageBubbleActions
                  message={message}
                  user={user}
                  isOwn={isOwn}
                  canModerateDelete={!isOwn && canModerate}
                  onReact={(emoji) => { void handleReact(emoji); }}
                  onReply={handleReply}
                  quotedSelection={quotedSelection}
                  onQuoteSelection={handleQuoteSelection}
                  onCopy={handleCopy}
                  onForward={handleForward}
                  onPin={handlePin}
                  onDelete={handleDelete}
                  onEdit={handleEdit}
                />
              </ContextMenuContent>
            </ContextMenu>
          </div>

              {/* Reactions under message - always visible when there are reactions */}
              {groupedReactions.size > 0 && (
                <div className="flex items-center gap-1 mt-1 select-none">
                  {Array.from(groupedReactions).map(([emoji, data]) => (
                    <button
                      key={emoji}
                      type="button"
                      onClick={() => handleReact(emoji)}
                      className={cn(
                        'inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-xs border transition-colors',
                        'hover:bg-muted/80',
                        data.users.includes(user?.id || '')
                          ? 'bg-primary/10 border-primary'
                          : 'bg-muted border-muted-foreground/20'
                      )}
                       title={data.users.map(uid => participantNames.get(uid) || uid).join(', ')}
                    >
                      <span>{emoji}</span>
                      <span className="text-[10px] text-muted-foreground">{data.count}</span>
                    </button>
                  ))}
                </div>
              )}
        </div>
      </div>
    </div>
  );
});

