import { ArrowUpDown, Ban, Crown, MoreVertical, Shield, UserMinus } from 'lucide-react';
import { useState } from 'react';

import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import type { StringKey } from '@/i18n';
import { t } from '@/i18n';
import { formatPresenceStatus } from '@/lib/datetime';
import { cn } from '@/lib/utils';
import type { GroupParticipant, UserRole } from '@/types';

interface GroupMemberItemProps {
  participant: GroupParticipant;
  isCurrentUser: boolean;
  /** Текущий пользователь — админ или выше (для отображения). */
  isAdmin: boolean;
  /** Право менять роли (только OWNER). */
  canChangeRoles: boolean;
  /** Право исключать участника (OWNER/ADMIN/MODERATOR по лестнице). */
  canRemove: boolean;
  /** GV2 (feature 2026-12-23): право банить участника. */
  canBan?: boolean;
  onRoleChange: (role: UserRole) => void;
  onRemove: () => void;
  /** GV2: бан участника (исключение + блокировка возврата). */
  onBan?: () => void;
  onOpenContactCard?: (userId: string) => void;
}

const roleLabels: Record<UserRole, StringKey> = {
  OWNER: 'group.role.owner',
  ADMIN: 'group.role.admin',
  MODERATOR: 'group.role.moderator',
  MEMBER: 'group.role.member',
};

// Токен-палитра (план 005 B2): сырые purple-500/blue-500 заменены на
// токены — OWNER: warning (корона), ADMIN: primary, MODERATOR: muted.
// Иконки декоративны: роль продублирована текстом roleLabels (a11y).
const roleIcons: Record<UserRole, React.ReactNode> = {
  OWNER: <Crown className="h-3 w-3 text-warning" />,
  ADMIN: <Shield className="h-3 w-3 text-primary" />,
  MODERATOR: <Shield className="h-3 w-3 text-muted-foreground" />,
  MEMBER: null,
};

export function GroupMemberItem({
  participant,
  isCurrentUser,
  isAdmin: _isAdmin,
  canChangeRoles,
  canRemove,
  canBan = false,
  onRoleChange,
  onRemove,
  onBan,
  onOpenContactCard,
}: GroupMemberItemProps) {
  const [isMenuOpen, setIsMenuOpen] = useState(false);

  // Меню действий доступно, если есть хоть одно право над участником
  // (роль/исключение/бан) или это карточка самого себя (плашка «Это вы»).
  const hasActions = canChangeRoles || canRemove || canBan || isCurrentUser;

  // Статус — единая лестница присутствия (§6.4, lib/datetime):
  // та же семантика, что в шапке чата и списке устройств.
  const getStatusText = () => {
    if (participant.status === 'online') return t('presence.online');
    if (participant.lastSeen) return formatPresenceStatus(participant.lastSeen);
    return t('presence.offline');
  };

  const displayName = participant.displayName || participant.username;

  return (
    <div
      className={`flex items-center gap-3 p-2 rounded-lg hover:bg-muted/50 transition-colors ${
        isCurrentUser ? 'bg-muted/30' : ''
      }`}
    >
      <div className="relative">
        <button
          type="button"
          onClick={() => onOpenContactCard?.(participant.userId)}
          className={cn(
            "h-9 w-9 rounded-full overflow-hidden p-0 border-0 bg-transparent cursor-pointer",
            onOpenContactCard && "hover:ring-2 hover:ring-primary/50 transition-all"
          )}
          title={t('access.openProfile', { name: displayName })}
        >
          <Avatar className="h-full w-full">
            <AvatarImage src={participant.avatar} alt={participant.username} />
            <AvatarFallback>
              {participant.username.charAt(0).toUpperCase()}
            </AvatarFallback>
          </Avatar>
        </button>
        {participant.status === 'online' && (
          <span className="absolute bottom-0 right-0 h-2.5 w-2.5 rounded-full bg-success border-2 border-background" />
        )}
      </div>

      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => onOpenContactCard?.(participant.userId)}
            className={cn(
              "font-medium text-sm truncate text-left",
              onOpenContactCard && "cursor-pointer hover:underline"
            )}
            title={t('access.openProfile', { name: displayName })}
          >
            {displayName}
          </button>
          {roleIcons[participant.role]}
        </div>
        <div className="flex items-center gap-2">
          <span className="text-xs text-muted-foreground truncate">
            @{participant.username}
          </span>
          {participant.status !== 'online' && (
            <span className="text-xs text-muted-foreground">
              • {getStatusText()}
            </span>
          )}
        </div>
      </div>

      {/* Бейдж роли */}
      {participant.role !== 'MEMBER' && (
        <span className="text-xs text-muted-foreground shrink-0">
          {t(roleLabels[participant.role])}
        </span>
      )}

      {/* Меню действий */}
      {hasActions && (
        <DropdownMenu open={isMenuOpen} onOpenChange={setIsMenuOpen}>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={t('access.memberActions')}>
              <MoreVertical className="h-4 w-4" aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {canChangeRoles && !isCurrentUser && (
              <>
                {participant.role !== 'ADMIN' && (
                  <DropdownMenuItem onClick={() => onRoleChange('ADMIN')}>
                    <Shield className="h-4 w-4" />
                    {t('group.member.makeAdmin')}
                  </DropdownMenuItem>
                )}
                {participant.role !== 'MODERATOR' && (
                  <DropdownMenuItem onClick={() => onRoleChange('MODERATOR')}>
                    <Shield className="h-4 w-4" />
                    {t('group.member.makeModerator')}
                  </DropdownMenuItem>
                )}
                {participant.role !== 'MEMBER' && (
                  <DropdownMenuItem onClick={() => onRoleChange('MEMBER')}>
                    <ArrowUpDown className="h-4 w-4" />
                    {t('group.member.demote')}
                  </DropdownMenuItem>
                )}
              </>
            )}
            {canRemove && !isCurrentUser && (
              <>
                {(canChangeRoles || canBan) && <DropdownMenuSeparator />}
                <DropdownMenuItem
                  onClick={onRemove}
                  className="text-destructive focus:text-destructive"
                >
                  <UserMinus className="h-4 w-4" />
                  {t('group.member.remove')}
                </DropdownMenuItem>
              </>
            )}
            {canBan && !isCurrentUser && (
              <DropdownMenuItem
                onClick={() => onBan?.()}
                className="text-destructive focus:text-destructive"
              >
                <Ban className="h-4 w-4" />
                {t('group.member.ban')}
              </DropdownMenuItem>
            )}
            {isCurrentUser && (
              <DropdownMenuItem className="text-muted-foreground">
                {t('group.member.you')}
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}
