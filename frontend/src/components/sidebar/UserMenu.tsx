import {
  LogOut,
  Settings,
  Star,
  User,
  Users} from 'lucide-react';
import { useState } from 'react';

import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu';
import { Skeleton } from '@/components/ui/skeleton';
import { useWebSocketContext } from '@/contexts/WebSocketContext';
import { t } from '@/i18n';
import { useCachedAvatarFallback } from '@/lib/avatar/use-cached-avatar';
import type { User as UserType } from '@/types';

import { ProfileModal } from './ProfileModal';

interface UserMenuProps {
  user: UserType | null;
  onLogout: () => void;
  onOpenSettings: () => void;
  onOpenContacts?: (() => void) | undefined;
  onOpenFavorites?: (() => void) | undefined;
}

export function UserMenu({
  user,
  onLogout,
  onOpenSettings,
  onOpenContacts,
  onOpenFavorites
}: UserMenuProps) {
  const [isProfileModalOpen, setIsProfileModalOpen] = useState(false);
  // Own presence: the live WS connection is the source of truth. The user
  // object's `status` is a snapshot from GET /auth/me at page load (before
  // the WS handshake flips it to ONLINE server-side), so it permanently
  // showed «офлайн» after F5 even with a healthy connection.
  const { isConnected } = useWebSocketContext();

  // Клиентский кеш аватарок (директива 2026-09-22): собственная аватарка —
  // write-through при каждом изменении + мгновенный показ из кеша, пока
  // свежий ответ /auth/me в полёте. Хук обязан вызываться до ранних return.
  const ownAvatar = useCachedAvatarFallback('user', user?.id, user?.avatar);

  // Show loading state when user is null
  if (!user) {
    return (
      <div className="flex items-center gap-3 px-3 py-2">
        <Skeleton className="h-9 w-9 rounded-full" />
        <div className="flex-1">
          <Skeleton className="h-4 w-24 mb-1" />
          <Skeleton className="h-3 w-16" />
        </div>
      </div>
    );
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            className="w-full flex items-center gap-3 px-3 py-2 h-auto rounded-md hover:bg-muted/50 transition-colors"
          >
            <Avatar className="h-9 w-9">
              {ownAvatar ? (
                <AvatarImage src={ownAvatar} alt={user.username} />
              ) : (
                <AvatarFallback className="bg-primary/10">
                  <span className="text-sm font-medium text-primary">
                    {user.username.charAt(0).toUpperCase()}
                  </span>
                </AvatarFallback>
              )}
            </Avatar>
            <div className="flex-1 text-left">
              <span className="text-sm font-medium block truncate">
                {user.username}
              </span>
              <span className="text-xs text-muted-foreground block truncate">
                {isConnected ? t('presence.online') : t('presence.offline')}
              </span>
            </div>
          </Button>
        </DropdownMenuTrigger>

        <DropdownMenuContent align="start" className="w-56">
          <DropdownMenuLabel>{t('userMenu.account')}</DropdownMenuLabel>
          <DropdownMenuSeparator />

          <DropdownMenuItem onClick={() => setIsProfileModalOpen(true)}>
            <User className="w-4 h-4" />
            {t('userMenu.profile')}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => onOpenContacts?.()}>
            <Users className="w-4 h-4" />
            {t('userMenu.contacts')}
          </DropdownMenuItem>
          {onOpenFavorites && (
            <DropdownMenuItem onClick={onOpenFavorites}>
              <Star className="w-4 h-4" />
              {t('userMenu.favorites')}
            </DropdownMenuItem>
          )}

          <DropdownMenuSeparator />

          <DropdownMenuItem onClick={onOpenSettings}>
            <Settings className="w-4 h-4" />
            {t('userMenu.settings')}
          </DropdownMenuItem>

          <DropdownMenuSeparator />

          <DropdownMenuItem
            onClick={onLogout}
            className="text-destructive focus:text-destructive"
          >
            <LogOut className="w-4 h-4" />
            {t('userMenu.logout')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <ProfileModal
        open={isProfileModalOpen}
        onOpenChange={setIsProfileModalOpen}
      />
    </>
  );
}
