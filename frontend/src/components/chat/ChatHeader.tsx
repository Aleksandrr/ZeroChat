import { Archive, ArrowLeft, BellOff, Download, Info, LogOut, MoreVertical, Pencil, Phone, Pin, Search, Trash2, Video } from 'lucide-react';
import { useState } from 'react';

import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { toast } from '@/components/ui/toast';
import { useChat } from '@/contexts';
import { useCall } from '@/contexts/CallContext';
import { useGroupCall } from '@/contexts/GroupCallContext';
import { useIsMobile } from '@/hooks/use-mobile';
import { t, tPlural } from '@/i18n';
import { useCachedAvatarFallback } from '@/lib/avatar/use-cached-avatar';
import { formatPresenceStatus, formatTime } from '@/lib/datetime';
import { cn } from '@/lib/utils';
import type { Chat, GroupInfo, User } from '@/types';

import { ConfirmAlertDialog, TypingIndicator } from './chat-header-parts';
import { FavoritesChatHeader, SystemChatHeader } from './ChatHeaderSpecial';
import { GroupEditDialog } from './GroupEditDialog';

interface ChatHeaderProps {
  chat: Chat;
  currentUser: User;
  onOpenContactCard?: ((userId: string) => void) | undefined;
  onOpenDeleteDialog?: ((chatId: string) => void) | undefined;
  onBack?: (() => void) | undefined;
  // Opens the group info panel (members/roles/invite/settings). Only
  // provided for group chats — ChatLayout owns the panel.
  onOpenGroupInfo?: (() => void) | undefined;
  // For real-time status updates from context
}

// Typing indicator with shimmer animation
export function ChatHeader({ chat, currentUser, onOpenContactCard, onOpenDeleteDialog, onBack, onOpenGroupInfo }: ChatHeaderProps) {
  // Get all context values at the top - hooks must be called before any conditional returns
  const { getTypingUsers, chats: contextChats, clearChat, muteChat, unmuteChat, archiveChat, unarchiveChat, pinChat, unpinChat, leaveChat } = useChat();
  const isMobile = useIsMobile();
  // Call functionality — hook is declared unconditionally BEFORE the
  // favorites/system early returns so the hook order is identical in every
  // branch (rules-of-hooks; switching chat types must not reorder hooks).
  const { startCall } = useCall();
  const { startGroupCall } = useGroupCall();
  // Клиентский кеш аватарок (директива 2026-09-22): шапка показывает
  // последнюю известную аватарку чата, пока свежий ответ ещё в полёте.
  // Тоже выше ранних return'ов — стабильный порядок хуков.
  const headerAvatar = useCachedAvatarFallback('chat', chat?.id, chat?.avatar);
  // Edit-dialog state is likewise hoisted above the early returns.
  const [editDialogOpen, setEditDialogOpen] = useState(false);
  // Delete dialog state removed - now managed by ChatLayout

  // P0-9: AlertDialog state — replaces native confirm() for clear-chat / leave-group.
  // Declared before any early return so the hook order is stable across all
  // render branches (favorites / system / main chat header).
  const [confirmDialog, setConfirmDialog] = useState<{
    open: boolean;
    title: string;
    description: string;
    onConfirm: () => void | Promise<void>;
  }>({ open: false, title: '', description: '', onConfirm: () => undefined });

  const handleClearChat = async () => {
    if (!chat) return;
    try {
      await clearChat(chat.id);
    } catch (error) {
      console.error('Clear chat failed:', error);
      toast.error(t('chat.clearFailed'), error instanceof Error ? error.message : undefined);
    }
  };

  const handleExportChat = async () => {
    if (!chat) return;
    // Клиентский экспорт (директива 2026-09-24): сборка из локальной
    // расшифрованной копии IndexedDB. Модуль тяжёлый (zip-writer) —
    // импортируем лениво, чтобы не занимать бюджет initial-бандла.
    try {
      const { exportChatToZip } = await import('@/lib/export/chat-export');
      const result = await exportChatToZip(chat);
      const url = URL.createObjectURL(result.blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = result.fileName;
      a.click();
      URL.revokeObjectURL(url);
      if (result.skippedMedia.length > 0) {
        toast.warning(t('chat.export.skippedMedia', { count: result.skippedMedia.length }));
      }
    } catch (error) {
      console.error('Export chat failed:', error);
      toast.error(t('chat.export.failed'), error instanceof Error ? error.message : undefined);
    }
  };

  const handlePin = async () => {
    if (!chat) return;
    try {
      if (chat.isPinned) {
        await unpinChat(chat.id);
      } else {
        await pinChat(chat.id);
      }
    } catch (error) {
      console.error('[ChatHeader] pin/unpin chat failed:', error);
      toast.error(t('chat.pinFailed'), error instanceof Error ? error.message : undefined);
    }
  };

  // Delete handler removed - now handled by DeleteChatDialog in ChatLayout

  

  // Handle favorites chat specially
  if (chat.type === 'favorites') {
    return (
      <FavoritesChatHeader
        isMobile={isMobile}
        onBack={onBack}
        confirmDialog={confirmDialog}
        setConfirmDialog={setConfirmDialog}
        onClearChat={() => { void handleClearChat(); }}
        chatId={chat.id}
        onOpenDeleteDialog={onOpenDeleteDialog}
      />
    );
  }

  // Handle system chat specially
  if (chat.isSystem) {
    return (
      <SystemChatHeader
        isMobile={isMobile}
        onBack={onBack}
        confirmDialog={confirmDialog}
        setConfirmDialog={setConfirmDialog}
        onClearChat={() => { void handleClearChat(); }}
        chatId={chat.id}
      />
    );
  }

  // Получаем собеседника (для личных чатов)
  // After F5, participants may only contain otherParticipant (without current user)
  // So we try to find other participant, or fall back to first participant, or use chat.name
  const otherParticipantBase = chat.type === 'private' 
    ? (chat.participants.find(p => p.id !== currentUser.id) || chat.participants[0])
    : null;
  
  // Get real-time status from context
  const contextChat = contextChats.find(c => c.id === chat.id);
  const otherParticipantFromContext = contextChat?.participants.find(p => p.id !== currentUser.id);
  
  // Merge: use base participant but override with context status
  const otherParticipant = otherParticipantBase && otherParticipantFromContext
    ? { ...otherParticipantBase, status: otherParticipantFromContext.status, lastSeen: otherParticipantFromContext.lastSeen }
    : otherParticipantBase;

   // Get typing users for this chat
   const typingUsers = getTypingUsers(chat.id);
   const isOtherParticipantTyping = otherParticipant && typingUsers.some(u => u.userId === otherParticipant.id);

   // Формат статуса — единая лестница присутствия (§6.4, lib/datetime)
   const formatStatus = (user: User) => {
    if (user.status === 'online') {
      return t('presence.online');
    } else if (user.lastSeen) {
      return formatPresenceStatus(user.lastSeen);
    }
    return t('presence.offline');
  };

  // Get status text - show typing indicator instead of status if someone is typing
  const getStatusText = () => {
    if (chat.type === 'group') {
      // For group chats, show participant count with proper pluralization (U6)
      return tPlural('dialogs.membersCount', chat.participants.length);
    }
    if (chat.type === 'private' && otherParticipant) {
      if (isOtherParticipantTyping) {
        return <TypingIndicator />;
      }
      // If user is typing, they are effectively online
      // This handles the case when presence hasn't updated yet
      return formatStatus(otherParticipant);
    }
    return null;
  };
  
  // Note: isUserOnline and showInfoButton were previously computed but not used in current UI
  void otherParticipant;

  // Calls need a REAL chat: a virtual chat (pre-first-message placeholder,
  // id "virtual-…") has no server-side chatUsers row, so the call_offer's
  // shared-chat check would reject the call with a silent 'failed'. Hide
  // the buttons until the first message materializes the chat.
  const isVirtualChat = chat.id.startsWith('virtual-');
  const canCall = ((chat.type === 'private' && otherParticipant) || chat.isGroup) && !isVirtualChat;

  const handleVoiceCall = () => {
    if (chat.isGroup) {
      // Unified LiveKit engine: group calls ring every member.
      void startGroupCall(chat, 'audio');
      return;
    }
    if (!otherParticipant) return;
    // The chat object rides along (iter58): the caller needs its
    // participants to deliver the E2EE room key through the Signal
    // channel before ringing.
    void startCall(otherParticipant.id, otherParticipant.displayName || otherParticipant.username, 'audio', chat.id, chat);
  };

  const handleVideoCall = () => {
    if (chat.isGroup) {
      void startGroupCall(chat, 'video');
      return;
    }
    if (!otherParticipant) return;
    void startCall(otherParticipant.id, otherParticipant.displayName || otherParticipant.username, 'video', chat.id, chat);
  };

  // Command Bus integration - commandBus already declared at top

  const handleMute = async () => {
    if (!chat) return;
    if (chat.isMuted) {
      await unmuteChat(chat.id);
    } else {
      // Mute for 24 hours (timestamp in milliseconds)
      await muteChat(chat.id, Date.now() + 3600000 * 24);
    }
  };

  const handleArchive = async () => {
    if (!chat) return;
    if (chat.isArchived) {
      await unarchiveChat(chat.id);
    } else {
      await archiveChat(chat.id);
    }
  };

  const handleLeave = async () => {
    if (!chat) return;
    try {
      await leaveChat(chat.id);
    } catch (err) {
      console.error('[ChatHeader] leaveChat failed:', err);
      toast.error(t('messages.leaveChatFailed'), err instanceof Error ? err.message : undefined);
    }
  };

  // Build a minimal GroupInfo from the Chat object for the dialog's
  // initial state. The dialog dispatches `chat.update` and applies an
  // optimistic update; the canonical GroupInfo will be re-fetched by
  // GroupChatInfo when its panel is opened.
  const groupInfoForEdit: GroupInfo | null = chat.isGroup
    ? {
        id: chat.id,
        name: chat.name || '',
        avatar: chat.avatar,
        description: chat.description ?? null,
        isGroup: true,
        requireApproval: chat.requireApproval ?? false,
        historyAccess: chat.historyAccess ?? 'ALL',
        createdBy: {
          id: chat.createdById || '',
          username: chat.participants.find(p => p.id === chat.createdById)?.username || '',
        },
        inviteCode: chat.inviteCode,
        inviteCodeExpiresAt: chat.inviteCodeExpiresAt,
        participants: chat.participants.map(p => ({
          userId: p.id,
          username: p.username,
          displayName: p.displayName,
          avatar: p.avatar,
          role: (p as { role?: 'OWNER' | 'ADMIN' | 'MODERATOR' | 'MEMBER' }).role ?? 'MEMBER',
          joinedAt: (p as { joinedAt?: string }).joinedAt ?? new Date().toISOString(),
        })),
      }
    : null;

    const handleUpdate = () => {
      if (!chat.isGroup) return;
      setEditDialogOpen(true);
    };
  
    // Handle header click - open contact card for private chats, group
    // info panel for group chats (members/roles/invite/settings).
    const handleHeaderClick = () => {
      if (chat.type === 'private' && otherParticipant && onOpenContactCard) {
        onOpenContactCard(otherParticipant.id);
        return;
      }
      if (chat.isGroup && onOpenGroupInfo) {
        onOpenGroupInfo();
      }
    };
  
    return (
      <>
        <header
          className={cn(
            "h-14 border-b flex items-center justify-between px-4 bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/60",
            !isMobile && "cursor-pointer"
          )}
          {...(isMobile ? {} : {
            role: 'button' as const,
            tabIndex: 0,
            onClick: handleHeaderClick,
            onKeyDown: (e: React.KeyboardEvent) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                handleHeaderClick();
              }
            },
          })}
        >
      {/* Левая часть: кнопка назад (мобильные) + аватар и информация */}
      <div className="flex items-center gap-3">
        {isMobile && onBack && (
          <Button
            variant="ghost"
            size="default"
            onClick={() => {
              onBack();
            }}
            className="text-muted-foreground p-2"
          >
            <ArrowLeft className="h-6 w-6" />
          </Button>
        )}
        <Avatar className="h-10 w-10">
          {headerAvatar ? (
            <AvatarImage src={headerAvatar} alt={chat.name} />
          ) : (
            <AvatarFallback>
              {chat.type === 'group' ? (
                <span className="text-sm font-medium">
                  {chat.name?.charAt(0).toUpperCase() || 'G'}
                </span>
              ) : (
                <span className="text-sm font-medium">
                  {otherParticipant?.username?.charAt(0).toUpperCase() || '?'}
                </span>
              )}
            </AvatarFallback>
          )}
        </Avatar>

         <div className="flex flex-col">
           <span className="font-medium text-sm flex items-center gap-1">
             {chat.type === 'group' 
               ? chat.name 
               : otherParticipant?.displayName || otherParticipant?.username || t('chatList.unknownUser')}
             {chat.isPinned && (
               <Pin className="w-3 h-3 text-primary" />
             )}
           </span>
           {chat.type === 'private' && (
             <span className={`text-xs ${isOtherParticipantTyping ? 'text-primary font-medium' : 'text-muted-foreground'}`}>
               {getStatusText()}
             </span>
           )}
           {chat.isMuted && (
             <span className="text-xs text-muted-foreground flex items-center gap-1">
               <BellOff className="w-3 h-3" />
               {chat.mutedUntil ? t('chat.mutedUntil', { time: formatTime(chat.mutedUntil) }) : t('chat.muted')}
             </span>
           )}
           {chat.isArchived && (
             <span className="text-xs text-muted-foreground italic">
               {t('chat.archived')}
             </span>
           )}
         </div>
      </div>

       {/* Правая часть: действия */}
        {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- обёртка только останавливает всплытие событий к родителю; не интерактивный элемент */}
        <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
          {/* Call buttons — desktop: separate buttons, mobile: in dropdown */}
          {canCall && !isMobile && (
            <>
              <Button variant="ghost" size="icon" className="text-muted-foreground" onClick={handleVoiceCall} title={t('access.voiceCall')} aria-label={t('access.voiceCall')}>
                <Phone className="h-5 w-5" aria-hidden="true" />
              </Button>
              <Button variant="ghost" size="icon" className="text-muted-foreground" onClick={handleVideoCall} title={t('access.videoCall')} aria-label={t('access.videoCall')}>
                <Video className="h-5 w-5" aria-hidden="true" />
              </Button>
            </>
          )}

          {/* Кнопка поиска (заглушка) */}
          <Button variant="ghost" size="icon" className="text-muted-foreground" aria-label={t('access.search')}>
            <Search className="h-5 w-5" aria-hidden="true" />
          </Button>

          {/* Меню действий */}
          <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" className="text-muted-foreground" aria-label={t('access.chatActions')}>
              <MoreVertical className="h-5 w-5" aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
           <DropdownMenuContent align="end">
            {/* Call options — mobile dropdown */}
            {canCall && isMobile && (
              <>
                <DropdownMenuItem onClick={handleVoiceCall}>
                  <Phone className="w-4 h-4" />
                  {t('access.voiceCall')}
                </DropdownMenuItem>
                <DropdownMenuItem onClick={handleVideoCall}>
                  <Video className="w-4 h-4" />
                  {t('access.videoCall')}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
              </>
            )}
            {/* Инфо-панель группы: на десктопе — клик по хедеру
                (role=button), на мобайле хедер некликабелен — только
                через меню, иначе панель недостижима (участники/роли/
                мьют-настройки). */}
            {chat.isGroup && isMobile && onOpenGroupInfo && (
              <DropdownMenuItem onClick={onOpenGroupInfo}>
                <Info className="w-4 h-4" />
                {t('chat.menu.infoChat')}
              </DropdownMenuItem>
            )}
            <DropdownMenuItem onClick={handlePin}>
              <Pin className="w-4 h-4" />
              {chat.isPinned ? t('chat.menu.unpinChat') : t('chat.menu.pinChat')}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={handleMute}>
              <BellOff className="w-4 h-4" />
              {chat.isMuted ? t('chat.menu.unmute') : t('chat.menu.mute')}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={handleArchive}>
              <Archive className="w-4 h-4" />
              {chat.isArchived ? t('chat.menu.unarchive') : t('chat.menu.archive')}
            </DropdownMenuItem>
            {chat.type === 'group' && (
              <>
                <DropdownMenuItem onClick={handleUpdate}>
                  <Pencil className="w-4 h-4" />
                  {t('dialogs.groupInfo.editGroup')}
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => setConfirmDialog({
                  open: true,
                  title: t('dialogs.groupInfo.leaveTitle'),
                  description: t('dialogs.groupInfo.leaveDescription'),
                  onConfirm: () => { void handleLeave(); },
                })} className="text-destructive focus:text-destructive">
                  <LogOut className="w-4 h-4" />
                  {t('dialogs.groupInfo.leave')}
                </DropdownMenuItem>
              </>
            )}
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => setConfirmDialog({
              open: true,
              title: t('dialogs.clearHistory.title'),
              description: t('dialogs.clearHistory.description'),
              onConfirm: () => { void handleClearChat(); },
            })}>
              <Trash2 className="w-4 h-4" />
              {t('chat.menu.clearHistory')}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={handleExportChat}>
              <Download className="w-4 h-4" />
              {t('chat.menu.export')}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => onOpenDeleteDialog?.(chat.id)} className="text-destructive">
              <Trash2 className="w-4 h-4" />
              {t('chat.menu.delete')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

      </div>
    </header>

      {/* Group edit dialog — opened from the "Редактировать группу" dropdown item */}
      {groupInfoForEdit && (
        <GroupEditDialog
          open={editDialogOpen}
          onOpenChange={setEditDialogOpen}
          chatId={chat.id}
          groupInfo={groupInfoForEdit}
        />
      )}
      <ConfirmAlertDialog
        confirmDialog={confirmDialog}
        setConfirmDialog={setConfirmDialog}
      />
      </>
    );
  }

// Helper component that renders the shared AlertDialog instance. Rendered
// at the bottom of every ChatHeader return path (favorites / system / main)
