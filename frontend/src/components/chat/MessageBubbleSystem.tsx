/**
 * SYSTEM-message bubble: centered card with reactions panel and context
 * menu. Extracted from MessageBubble.tsx (RULES.md §1.11).
 */

import * as Popover from '@radix-ui/react-popover';
import { ChevronDown, Copy, Edit, Forward, Pin, Reply, Trash2 } from 'lucide-react';
import { memo, useMemo } from 'react';

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@/components/ui/context-menu';
import { t } from '@/i18n';
import { formatTime } from '@/lib/datetime';
import { cn } from '@/lib/utils';
import type { Message, User } from '@/types';

import { ANIMATION_WINDOW_MS, QUICK_REACTIONS_FOR_MENU } from './message-bubble-utils';
import { QUICK_REACTIONS } from './ReactionPicker';

export interface MessageBubbleSystemProps {
  message: Message;
  isOwn: boolean;
  showAvatar: boolean;
  showName: boolean;
  highlighted: boolean;
  user: User | null;
  groupedReactions: Map<string, { count: number; users: string[] }>;
  participantNames: Map<string, string>;
  onReact: (emoji: string) => void;
  onReply: () => void;
  onCopy: () => void;
  onForward: () => void;
  onPin: () => void;
  onDelete: () => void;
  onEdit: () => void;
}

export const MessageBubbleSystem = memo(function MessageBubbleSystem({
  message,
  isOwn,
  showAvatar,
  showName,
  highlighted,
  user,
  groupedReactions,
  participantNames,
  onReact,
  onReply,
  onCopy,
  onForward,
  onPin,
  onDelete,
  onEdit,
}: MessageBubbleSystemProps) {
  const handleReact = onReact;
  const handleReply = onReply;
  const handleCopy = onCopy;
  const handleForward = onForward;
  const handlePin = onPin;
  const handleDelete = onDelete;
  const handleEdit = onEdit;
  const systemName = 'ZeroChat';
  const shouldAnimate = useMemo(() => {
    const messageTime = new Date(message.createdAt).getTime();
    const currentTime = Date.now();
    const timeDiff = currentTime - messageTime;
    return timeDiff < ANIMATION_WINDOW_MS;
  }, [message.createdAt]);
  const canEdit = useMemo(() => {
    if (!user || message.senderId !== user.id) return false;
    const messageTime = new Date(message.createdAt).getTime();
    const now = Date.now();
    const hoursDiff = (now - messageTime) / (1000 * 60 * 60);
    return hoursDiff < 24;
  }, [user, message.senderId, message.createdAt]);

  return (
      <div
        className={cn(
          'w-full',
          highlighted && 'bg-primary/10 transition-colors duration-500'
        )}
      >
        <div
          className={cn(
            'flex w-full mb-2 items-end justify-start',
            shouldAnimate && 'animate-message'
          )}
        >
          {showAvatar && (
            <div className="flex-shrink-0 mr-2 w-8">
              <div className="w-8 h-8 rounded-full bg-muted flex items-center justify-center">
                <span className="text-xs font-medium">{systemName.charAt(0).toUpperCase()}</span>
              </div>
            </div>
          )}

          <div className="flex flex-col items-start">
            {showName && (
              <span className="text-xs text-muted-foreground mb-0.5 ml-1">{systemName}</span>
            )}

            <div className="relative">
              <ContextMenu>
                <ContextMenuTrigger>
                  <div
                    className={cn(
                      'chat-bubble cursor-context-menu',
                      'w-fit break-words',
                      'max-w-[85vw] lg:max-w-md',
                      'px-2 py-1',
                      'pr-14 pb-1',
                      'chat-bubble-other'
                    )}
                  >
                    <p className="whitespace-pre-wrap">
                      {message.content || t('message.systemPlaceholder')}
                    </p>

                    <div className="absolute bottom-1 right-2 flex items-center gap-1 text-[10px] text-muted-foreground select-none">
                      <span>{formatTime(message.createdAt)}</span>
                    </div>
                  </div>
                </ContextMenuTrigger>

                {/* Reactions Panel Above Context Menu - only existing reactions, no picker */}
                {groupedReactions.size > 0 && (
                  <div className="p-2 rounded-lg bg-muted/50 border mb-2 z-50">
                    <div className="flex items-center gap-1 flex-wrap">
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
                              : 'bg-background border-muted-foreground/20'
                          )}
                          title={data.users.map(uid => participantNames.get(uid) || uid).join(', ')}
                        >
                          <span>{emoji}</span>
                          <span className="text-[10px] text-muted-foreground">{data.count}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <ContextMenuContent className="p-0 bg-transparent border-none shadow-none">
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
                    {isOwn && (
                      <>
                        <ContextMenuSeparator />
                        <ContextMenuItem onClick={handleDelete} className="text-destructive h-11 lg:h-auto">
                          <Trash2 className="w-5 h-5 lg:w-4 lg:h-4" aria-hidden="true" />
                          {t('common.delete')}
                        </ContextMenuItem>
                      </>
                    )}
                  </div>
                </ContextMenuContent>
              </ContextMenu>
            </div>
          </div>
        </div>
      </div>
    );
});
