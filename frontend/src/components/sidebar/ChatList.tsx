import { useNavigate } from '@tanstack/react-router';
import { Archive, Bell, Pin, Search, VolumeOff } from 'lucide-react';
import { memo, useCallback, useEffect, useMemo, useState } from 'react';

import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { useAuth,useChat } from '@/contexts';
import { useIsMobile } from '@/hooks/use-mobile';
import { usePullToRefresh } from '@/hooks/usePullToRefresh';
import { t } from '@/i18n';
import { getAllCachedAvatars } from '@/lib/avatar/avatar-cache';
import { formatChatListTimestamp } from '@/lib/datetime';
import { getAllFolders, type StoredFolder } from '@/lib/messages/db';
import { cn } from '@/lib/utils';
import { useChats } from '@/queries';
import { useFolderStore, useUnreadCount } from '@/stores';

import { ChatListSkeleton } from './ChatListSkeleton';
import { MobileFolderTabs } from './MobileFolderTabs';
import { useFolderSwipe } from './use-folder-swipe';

export function ChatList() {
  // Get chats from TanStack Query for caching/refresh
  const { data: queryChats, isLoading: queryLoading, refetch } = useChats();
  const isMobile = useIsMobile();

  // Pull-to-refresh for mobile
  const { pullState, containerRef, handlers: pullHandlers } = usePullToRefresh({
    onRefresh: async () => {
      await refetch();
    },
    threshold: 80,
  });

  // Folder filter (mobile tabs). On desktop FolderRail (another agent)
  // drives the same store; we filter the chat list here either way so the
  // shared selection is honoured in both layouts.
  const selectedFolderId = useFolderStore((s) => s.selectedFolderId);
  const selectFolder = useFolderStore((s) => s.selectFolder);
  const [folders, setFolders] = useState<StoredFolder[]>([]);

  // Клиентский кеш аватарок (директива 2026-09-22): один проход по кешу
  // на обновление списка чатов — элементы без свежей аватарки в ответе
  // API показывают последнюю известную. Тройная семантика fresh-значения —
  // см. getChatDisplayInfo ниже.
  const [cachedAvatars, setCachedAvatars] = useState<Map<string, string>>(new Map());
  useEffect(() => {
    let cancelled = false;
    void getAllCachedAvatars().then(map => {
      if (!cancelled) setCachedAvatars(map);
    });
    return () => {
      cancelled = true;
    };
  }, [queryChats]);

  // Load folder list for swipe-tab navigation. Only relevant on mobile,
  // but cheap to keep in sync on desktop too (single IndexedDB read).
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const list = await getAllFolders();
        if (!cancelled) setFolders(list);
      } catch (e) {
        console.error('[ChatList] folder load failed:', e);
      }
    };
    void load();
    const handler = () => void load();
    window.addEventListener('zerochat:folders-updated', handler);
    return () => {
      cancelled = true;
      window.removeEventListener('zerochat:folders-updated', handler);
    };
  }, []);

  // --- Swipe-to-switch-tab (mobile only) ---
  const { handleTouchStart, handleTouchEnd } = useFolderSwipe({
    folders,
    selectedFolderId,
    selectFolder,
  });

  // Force refetch chats when sync completes
  useEffect(() => {
    const handleSyncComplete = () => {
      void refetch();
    };

    window.addEventListener('zerochat:sync-complete', handleSyncComplete);
    return () => window.removeEventListener('zerochat:sync-complete', handleSyncComplete);
  }, [refetch]);
  
  // Use ChatContext for active chat selection and real-time updates
  const { chats: contextChats, activeChat, getTypingUsers } = useChat();
  const { user: currentUser } = useAuth();
  const navigate = useNavigate();
  const [searchQuery, setSearchQuery] = useState('');
 
  // Find system chat from reactive sources (contextChats or queryChats)
  // This ensures reactivity when system chat appears
  const systemChat = useMemo(() =>
    contextChats.find(c => c.isSystem) || queryChats?.find(c => c.isSystem),
    [contextChats, queryChats]
  );
  const systemChatId = systemChat?.id || '';
  const systemUnreadCount = useUnreadCount(systemChatId);

  // Override system chat unreadCount with direct store subscription
  // This ensures immediate reactivity for system chat counter
  const baseChats = queryChats ?? contextChats;
  const chatsWithSystemOverride = useMemo(() => {
    if (!systemChatId) return baseChats;
    return baseChats.map((chat) =>
      chat.id === systemChatId ? { ...chat, unreadCount: systemUnreadCount } : chat
    );
  }, [baseChats, systemChatId, systemUnreadCount]);
  
  const chatsLoading = queryLoading && contextChats.length === 0;

  // Фильтрация чатов: folder filter (if any) + search filter + sort
  const filteredChats = useMemo(() => {
    // Folder filter — applied first. System chat has no folderId, so it
    // disappears when a specific folder is selected (matches Telegram's
    // default behavior for custom folders).
    let result = chatsWithSystemOverride as typeof chatsWithSystemOverride;
    if (selectedFolderId) {
      result = result.filter(chat => chat.folderId === selectedFolderId);
    }

    return result.filter(chat => {
      // Системный чат всегда показываем (если прошёл folder filter выше)
      if (chat.isSystem) return true;
      
      // Для direct чатов ищем по имени участника (не по chat.name)
      // Для групповых чатов ищем по chat.name
      const searchTarget = chat.type === 'private'
        ? chat.participants.find((p) => p.id !== currentUser?.id)?.username || ''
        : chat.name || '';
      
      return searchTarget.toLowerCase().includes(searchQuery.toLowerCase());
    }).sort((a, b) => {
      // Сортируем: закрепленные сначала, затем по времени
      if (a.isPinned && !b.isPinned) return -1;
      if (!a.isPinned && b.isPinned) return 1;
      
      // Если оба закреплены или оба не закреплены - сортируем по времени последнего сообщения
      // (новые сверху, чаты без сообщений в конце)
      const aTime = a.lastMessage?.createdAt ? new Date(a.lastMessage.createdAt).getTime() : 0;
      const bTime = b.lastMessage?.createdAt ? new Date(b.lastMessage.createdAt).getTime() : 0;
      
      return bTime - aTime;
    });
  }, [chatsWithSystemOverride, selectedFolderId, searchQuery, currentUser]);

  // Форматирование времени последнего сообщения — единый сервис дат
  // (§6.4): сегодня → время, в пределах недели → день недели, старше → дата.
  const formatTime = useCallback(
    (dateString: string) => formatChatListTimestamp(dateString),
    [],
  );

  // Обрезка текста
  const truncateText = useCallback((text: string, maxLength = 35) => {
    if (text.length <= maxLength) return text;
    return text.substring(0, maxLength) + '...';
  }, []);

  // Получение информации о чате для отображения
  const getChatDisplayInfo = useCallback((chat: typeof chatsWithSystemOverride[0]) => {
    // Аватарка с fallback'ом на клиентский кеш: непустое fresh — берём его;
    // null/'' — аватарка явно удалена (кеш не показываем); undefined — поле
    // не приехало, показываем последнюю закешированную.
    const withCacheFallback = (
      fresh: string | null | undefined,
      kind: 'user' | 'chat',
      id: string | undefined,
    ): string | undefined => {
      if (typeof fresh === 'string' && fresh !== '') return fresh;
      if (fresh === null || fresh === '') return undefined;
      return id ? cachedAvatars.get(`${kind}:${id}`) : undefined;
    };

    // Системный чат
    if (chat.isSystem) {
      return {
        name: 'ZeroChat',
        avatar: undefined,
        isOnline: false,
      };
    }

    if (chat.type === 'private') {
      // After F5, participants may only contain otherParticipant (without current user)
      // So we try to find other participant, or fall back to first participant, or use chat.name
      const otherParticipant = chat.participants.find((p) => p.id !== currentUser?.id) || chat.participants[0];
      return {
        name: otherParticipant?.displayName || otherParticipant?.username || chat.name || t('chatList.unknownUser'),
        avatar: withCacheFallback(otherParticipant?.avatar, 'user', otherParticipant?.id),
        isOnline: otherParticipant?.status === 'online',
      };
    }
    return {
      name: chat.name || t('chatList.groupFallback'),
      avatar: withCacheFallback(chat.avatar, 'chat', chat.id),
      isOnline: false,
    };
  }, [currentUser, cachedAvatars]);

  // Получение превью последнего сообщения или typing индикатора
  const getMessagePreview = useCallback((chat: typeof chatsWithSystemOverride[0], isTyping: boolean) => {
    // Show typing indicator if someone is typing
    if (isTyping) {
      return t('chatList.typing');
    }
    
    if (!chat.lastMessage) return t('chatList.noMessages');
    
    const isOwn = chat.lastMessage.senderId === currentUser?.id;
    const prefix = isOwn ? t('chatList.ownMessagePrefix') : '';
    
    // Check for media attachments
    const hasAttachments = chat.lastMessage.attachments && chat.lastMessage.attachments.length > 0;
    const messageType = chat.lastMessage.type;
    const content = chat.lastMessage.content;
    
    // If there are attachments, show media type
    if (hasAttachments && chat.lastMessage.attachments && chat.lastMessage.attachments.length > 0) {
      const firstAttachment = chat.lastMessage.attachments[0]!;
      const mediaLabels: Record<string, string> = {
        'image': t('media.image'),
        'video': t('media.video'),
        'audio': t('media.audio'),
        'voice': t('media.voice'),
        'file': t('media.file'),
      };
      const mediaType = firstAttachment.type;
      const mediaLabel = mediaLabels[mediaType] || t('media.fallback');
      
      // If there's a caption, show it along with media indicator
      if (content && content.trim()) {
        return `${prefix}${mediaLabel}: ${truncateText(content)}`;
      }
      
      return prefix + mediaLabel;
    }
    
    // If no attachments but has content, show text
    if (content && content.trim()) {
      return prefix + truncateText(content);
    }
    
    // If message has a type but no content and no attachments (legacy)
    if (messageType && messageType !== 'TEXT') {
      const typeLabels: Record<string, string> = {
        'IMAGE': t('media.image'),
        'VIDEO': t('media.video'),
        'AUDIO': t('media.audio'),
        'FILE': t('media.file'),
        'SYSTEM': t('media.system'),
      };
      return prefix + (typeLabels[messageType] || t('media.messageFallback'));
    }
    
    return t('chatList.noMessages');
  }, [currentUser, truncateText]);

  if (chatsLoading) {
    return <ChatListSkeleton />;
  }

  // Render the full layout (with search bar) even when there are no
  // results — otherwise the user can't edit/clear their search query.
  //
  // On mobile, the outer container also captures touchstart/touchend for
  // swipe-to-switch-folder. We attach on the OUTER div (not the scroll
  // area) so the gesture works anywhere over the list/tabs; touch events
  // bubble up from the inner pull-to-refresh container.
  return (
    <div
      className="flex flex-col h-full"
      onTouchStart={isMobile ? handleTouchStart : undefined}
      onTouchEnd={isMobile ? handleTouchEnd : undefined}
    >
      {/* Mobile folder tabs (horizontal pills). Renders null when there
          are no folders, so this is a no-op on desktop / fresh installs. */}
      {isMobile && <MobileFolderTabs />}

      {/* Поиск */}
      <div className="p-3 border-b">
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            placeholder={t('chatList.searchPlaceholder')}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="pl-9 bg-muted/50"
          />
        </div>
      </div>

      {/* Список чатов */}
       <div
         ref={containerRef}
         className="flex-1 min-w-0 w-full overflow-x-hidden overflow-y-auto"
         {...(isMobile ? pullHandlers : {})}
       >
         {filteredChats.length === 0 && (
           <div className="flex-1 flex items-center justify-center p-8 text-muted-foreground">
             <div className="text-center">
               <p className="text-sm">{searchQuery ? t('chatList.chatsNotFound') : t('chatList.noMessages')}</p>
             </div>
           </div>
         )}
         {/* Pull-to-refresh indicator */}
         {isMobile && pullState.isPulling && (
           <div
             className="flex items-center justify-center py-2 text-muted-foreground"
             style={{ height: `${pullState.pullDistance}px` }}
           >
             {pullState.isRefreshing ? (
               <div className="animate-spin rounded-full h-5 w-5 border-b-2 border-primary" />
             ) : (
               <span className="text-xs">
                 {pullState.pullDistance >= 80 ? t('chatList.pullToRefreshRelease') : t('chatList.pullToRefreshHint')}
               </span>
             )}
           </div>
         )}
         <div className="p-2">
          {/* Group: Pinned */}
          {(() => {
            const pinned = filteredChats.filter(chat => chat.isPinned && chat.type !== 'favorites' && !chat.isArchived);
            if (pinned.length === 0) return null;
            return (
              <>
                <div className="px-2 py-1 text-xs font-medium text-muted-foreground flex items-center gap-1 mt-2">
                  <Pin className="w-3 h-3" />
                  {t('chatList.groupPinned')}
                </div>
                {pinned.map(chat => renderChat(chat))}
              </>
            );
          })()}

           {/* Group: Regular chats (non-archived, non-favorites, non-pinned) */}
           {(() => {
             const regular = filteredChats.filter(chat => 
               !chat.isArchived && 
               chat.type !== 'favorites' && 
               !chat.isPinned
             );
            if (regular.length === 0) return null;
            return (
              <>
                <div className="px-2 py-1 text-xs font-medium text-muted-foreground mt-2">
                  {t('chatList.groupChats')}
                </div>
                {regular.map(chat => renderChat(chat))}
              </>
            );
          })()}

          {/* Group: Archived */}
          {(() => {
            const archived = filteredChats.filter(chat => chat.isArchived);
            if (archived.length === 0) return null;
            return (
              <>
                <div className="px-2 py-1 text-xs font-medium text-muted-foreground mt-2 flex items-center gap-1">
                  <Archive className="w-3 h-3" />
                  {t('chatList.groupArchived')}
                </div>
                {archived.map(chat => renderChat(chat))}
              </>
            );
          })()}
        </div>
      </div>
    </div>
  );

  // Helper function to render a single chat item
  function renderChat(chat: typeof filteredChats[0]) {
    const displayInfo = getChatDisplayInfo(chat);
    const isSelected = activeChat?.id === chat.id;
    
    // Check if someone is typing in this chat
    const typingUsers = getTypingUsers(chat.id);
    const otherParticipantId = chat.type === 'private'
      ? (chat.participants.find((p) => p.id !== currentUser?.id)?.id)
      : null;
    // For private chats: show typing only if the OTHER participant is typing.
    // For group chats: show typing if ANYONE is typing.
    const isTyping = chat.type === 'private'
      ? (otherParticipantId && typingUsers.some(u => u.userId === otherParticipantId))
      : typingUsers.length > 0;

        return (
          <button
            key={chat.id}
            onClick={() => {
              void navigate({ to: '/chat/$chatId', params: { chatId: chat.id } });
            }}
            className={cn(
              'w-full flex items-center gap-2 rounded-lg transition-colors overflow-hidden',
              'hover:bg-muted/50',
              'focus-visible:outline-none focus-visible:bg-muted/50 focus-visible:ring-[3px] focus-visible:ring-ring/50',
              isSelected && 'bg-muted/50',
              chat.isArchived && 'opacity-60',
              'max-w-full',
              isMobile ? 'p-3 min-h-15' : 'p-2'
            )}
          >
        {/* Аватар */}
        <div className="relative">
          {chat.isSystem ? (
            <div className="h-10 w-10 rounded-full bg-primary/10 flex items-center justify-center">
              <Bell className="h-5 w-5 text-primary" />
            </div>
          ) : (
            <Avatar className="h-10 w-10 shrink-0">
              {displayInfo.avatar ? (
                <AvatarImage src={displayInfo.avatar} alt={displayInfo.name} />
              ) : (
                <AvatarFallback className="bg-primary/10">
                  <span className="text-sm font-medium text-primary">
                    {displayInfo.name.charAt(0).toUpperCase()}
                  </span>
                </AvatarFallback>
              )}
            </Avatar>
          )}
          {chat.type === 'private' && !chat.isSystem && displayInfo.isOnline && (
            <span className="absolute bottom-0 right-0 h-3 w-3 rounded-full bg-success border-2 border-background" />
          )}
        </div>

        {/* Информация о чате */}
        <div className="flex-1 min-w-0 max-w-full text-left">
          <div className="flex items-center gap-2">
            <span className="font-medium truncate flex-1 min-w-0 max-w-full">{displayInfo.name}</span>
            <div className="flex items-center gap-1 shrink-0">
              {chat.isPinned && (
                <Pin className="h-3 w-3 text-primary shrink-0" />
              )}
              {chat.isMuted && (
                <VolumeOff className="h-3 w-3 text-muted-foreground shrink-0" />
              )}
              {chat.isArchived && (
                <Archive className="h-3 w-3 text-muted-foreground shrink-0" />
              )}
              {chat.lastMessage && (
                <span className="text-[11px] text-muted-foreground shrink-0">
                  {formatTime(chat.lastMessage.createdAt)}
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2 mt-1">
            <p className={`text-sm truncate flex-1 min-w-0 max-w-full ${isTyping ? 'text-primary font-medium' : 'text-muted-foreground'}`}>
              {getMessagePreview(chat, !!isTyping)}
            </p>

            {/* Непрочитанные - показываем только если > 0 */}
            {(chat.unreadCount ?? 0) > 0 && (
              <Badge
                variant="default"
                className="h-5 min-w-5 px-1.5 rounded-full text-xs shrink-0"
              >
                {chat.unreadCount! > 99 ? '99+' : chat.unreadCount}
              </Badge>
            )}
          </div>
        </div>
      </button>
    );
  }
}

// Skeleton для loading состояния
export default memo(ChatList);
