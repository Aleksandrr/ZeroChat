/**
 * Context-menu content for the regular message bubble: quick-reactions
 * card + main action menu (reply/copy/forward/pin/edit/delete).
 * Extracted from MessageBubble.tsx (RULES.md §1.11).
 */

import * as Popover from '@radix-ui/react-popover';
import { ChevronDown, Copy, Edit, Forward, Pin, Quote, Reply, Trash2 } from 'lucide-react';
import { useMemo } from 'react';

import {
  ContextMenuItem,
  ContextMenuSeparator,
} from '@/components/ui/context-menu';
import { t } from '@/i18n';
import { cn } from '@/lib/utils';
import type { Message, User } from '@/types';

import { QUICK_REACTIONS_FOR_MENU } from './message-bubble-utils';
import { QUICK_REACTIONS } from './ReactionPicker';

export interface MessageBubbleActionsProps {
  message: Message;
  user: User | null;
  isOwn: boolean;
  /** Модерационное право: удаление ЧУЖОГО сообщения (итерация #56) —
   *  вычисляется в MessageBubble по ролям из Chat.participants. */
  canModerateDelete?: boolean;
  onReact: (emoji: string) => void;
  onReply: () => void;
  /** Выделенный внутри сообщения фрагмент (есть → показать «Цитировать»). */
  quotedSelection?: string | null;
  /** Обработчик цитирования выделенного фрагмента. */
  onQuoteSelection?: ((fragment: string) => void) | undefined;
  onCopy: () => void;
  onForward: () => void;
  onPin: () => void;
  onDelete: () => void;
  onEdit: () => void;
}

export function MessageBubbleActions({
  message,
  user,
  isOwn,
  canModerateDelete = false,
  onReact,
  onReply,
  quotedSelection,
  onQuoteSelection,
  onCopy,
  onForward,
  onPin,
  onDelete,
  onEdit,
}: MessageBubbleActionsProps) {
  const handleReact = onReact;
  const handleReply = onReply;
  const handleCopy = onCopy;
  const handleForward = onForward;
  const handlePin = onPin;
  const handleDelete = onDelete;
  const handleEdit = onEdit;
  const canEdit = useMemo(() => {
    if (!user || message.senderId !== user.id) return false;
    const messageTime = new Date(message.createdAt).getTime();
    const now = Date.now();
    const hoursDiff = (now - messageTime) / (1000 * 60 * 60);
    return hoursDiff < 24;
  }, [user, message.senderId, message.createdAt]);

  return (
    <>
                  {/* Модуль реакций — отдельная карточка */}
                  <div className="bg-popover rounded-lg p-2 mb-2 shadow-sm">
                    <div className="flex items-center gap-1 flex-wrap">
                      {QUICK_REACTIONS_FOR_MENU.map((emoji: string) => {
                        const isActive = message.reactions?.some(r => r.userId === user?.id && r.emoji === emoji);
                        return (
                          <button
                            key={emoji}
                            type="button"
                            onClick={() => handleReact(emoji)}
                            className={cn(
                              'inline-flex items-center justify-center',
                              'w-10 h-10 lg:w-8 lg:h-8',
                              'rounded-md text-lg',
                              'hover:bg-muted transition-colors',
                              isActive ? 'bg-primary/20 ring-1 ring-primary' : ''
                            )}
                            title={emoji}
                          >
                            {emoji}
                          </button>
                        );
                      })}
                      {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- обёртка меню: только останавливает всплытие; не интерактивный элемент */}
<div onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
                        <Popover.Root>
                          <Popover.Trigger asChild>
                            <button
                              type="button"
                              className="inline-flex items-center justify-center ml-1 w-8 h-8 rounded-md text-sm hover:bg-muted transition-colors"
                              title={t('message.moreReactions')}
                            >
                              <ChevronDown className="w-4 h-4" />
                            </button>
                          </Popover.Trigger>
                          <Popover.Portal>
                            <Popover.Content
                              className="z-50 p-2 rounded-lg shadow-lg border bg-popover animate-in fade-in-0 zoom-in-95"
                              align="center"
                              side="bottom"
                              sideOffset={5}
                              collisionPadding={8}
                            >
                              <div className="flex flex-wrap gap-1 max-w-70">
                                {QUICK_REACTIONS.map((emoji) => {
                                  const isActive = message.reactions?.some(r => r.userId === user?.id && r.emoji === emoji);
                                  return (
                                    <button
                                      key={emoji}
                                      type="button"
                                      onClick={() => handleReact(emoji)}
                                      className={cn(
                                        'inline-flex items-center justify-center',
                                        'w-8 h-8 rounded-md text-lg',
                                        'transition-all hover:scale-125',
                                        isActive ? 'bg-primary/20 ring-1 ring-primary' : 'hover:bg-muted'
                                      )}
                                      title={emoji}
                                    >
                                      {emoji}
                                    </button>
                                  );
                                })}
                              </div>
                            </Popover.Content>
                          </Popover.Portal>
                        </Popover.Root>
                      </div>
                    </div>
                  </div>

                  {/* Основное меню — отдельная карточка с верхней границей */}
                  <div className="bg-popover rounded-lg shadow-sm">
                    {quotedSelection && onQuoteSelection && (
                      <ContextMenuItem
                        onClick={() => onQuoteSelection(quotedSelection)}
                        className="h-11 lg:h-auto"
                      >
                        <Quote className="w-5 h-5 lg:w-4 lg:h-4" aria-hidden="true" />
                        {t('composer.quoteSelected')}
                      </ContextMenuItem>
                    )}
                    <ContextMenuItem onClick={handleReply} className="h-11 lg:h-auto">
                      <Reply className="w-5 h-5 lg:w-4 lg:h-4" aria-hidden="true" />
                      {t('message.action.reply')}
                    </ContextMenuItem>
                    <ContextMenuItem onClick={handleForward} className="h-11 lg:h-auto">
                      <Forward className="w-5 h-5 lg:w-4 lg:h-4" aria-hidden="true" />
                      {t('message.action.forward')}
                    </ContextMenuItem>
                    <ContextMenuItem onClick={handleCopy} className="h-11 lg:h-auto">
                      <Copy className="w-5 h-5 lg:w-4 lg:h-4" aria-hidden="true" />
                      {t('message.action.copy')}
                    </ContextMenuItem>
                    <ContextMenuSeparator />
                    <ContextMenuItem onClick={handlePin} className="h-11 lg:h-auto">
                      <Pin className="w-5 h-5 lg:w-4 lg:h-4" aria-hidden="true" />
                      {message.isPinned ? t('message.action.unpin') : t('message.action.pin')}
                    </ContextMenuItem>
                    {canEdit && (
                      <ContextMenuItem onClick={handleEdit} className="h-11 lg:h-auto">
                        <Edit className="w-5 h-5 lg:w-4 lg:h-4" aria-hidden="true" />
                        {t('message.action.edit')}
                      </ContextMenuItem>
                    )}
                    {(isOwn || canModerateDelete) && (
                      <>
                        <ContextMenuSeparator />
                        <ContextMenuItem onClick={handleDelete} className="text-destructive h-11 lg:h-auto">
                          <Trash2 className="w-5 h-5 lg:w-4 lg:h-4" aria-hidden="true" />
                          {isOwn ? t('common.delete') : t('message.deleteForEveryone')}
                        </ContextMenuItem>
                      </>
                    )}
                  </div>
                </>
  );
}
