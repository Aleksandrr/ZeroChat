/**
 * Gv2AdminSections — GV2 private groups (feature 2026-12-23).
 *
 * Admin/owner-only group-info sections: access-control selects (owner),
 * the pending-invitee list (admins) and the ban list (admins).
 *
 * Lazy-loaded by GroupChatInfo ONLY when the viewer is an admin — a
 * rare role, so the JSX/handlers live outside the initial bundle
 * (bundle-budget compensation, same pattern as iter70 livekit splits).
 */

import { Ban, Hourglass, Loader2, Shield } from 'lucide-react';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/toast';
import { useChat } from '@/contexts/ChatContext';
import { useWebSocketContext } from '@/contexts/WebSocketContext';
import { t } from '@/i18n';
import type { GroupInfo as GroupInfoType, UserRole } from '@/types';

import { sendUnbanParticipant } from './gv2-commands';

interface Gv2AdminSectionsProps {
  chatId: string;
  groupInfo: GroupInfoType;
  currentUserRole: UserRole | undefined;
  onReload: () => void;
  onConfirm: (dialog: { title: string; description: string; onConfirm: () => void }) => void;
}

export function Gv2AdminSections({
  chatId,
  groupInfo,
  currentUserRole,
  onReload,
  onConfirm,
}: Gv2AdminSectionsProps) {
  const { removeParticipant } = useChat();
  const { commandBus } = useWebSocketContext();
  const [accessSaving, setAccessSaving] = useState(false);

  const isOwner = currentUserRole === 'OWNER';
  const pendingMembers = groupInfo.pendingParticipants ?? [];
  const bannedMembers = groupInfo.bannedMembers ?? [];

  if (!isOwner && pendingMembers.length === 0 && bannedMembers.length === 0) {
    return null;
  }

  /** OWNER-only: persist a GV2 access-control change via chat.update. */
  const handleAccessChange = async (
    field: 'attributesAccess' | 'memberAddAccess' | 'inviteLinkAccess',
    value: string,
  ) => {
    if (!commandBus) return;
    setAccessSaving(true);
    try {
      await commandBus.sendCommand(
        'chat.update',
        { chatId, updates: { [field]: value } },
        { encrypt: false },
      );
      toast.success(t('dialogs.groupInfo.accessUpdated'));
      onReload();
    } catch (error) {
      console.error('Failed to update access control:', error);
      toast.error(t('common.error'), t('dialogs.groupInfo.accessUpdateFailed'));
    } finally {
      setAccessSaving(false);
    }
  };

  return (
    <>
      {/* Права доступа (только владелец) */}
      {isOwner && (
        <div className="space-y-3">
          <h3 className="text-sm font-medium flex items-center gap-2">
            <Shield className="h-4 w-4" />
            {t('dialogs.groupInfo.accessTitle')}
          </h3>
          <div className="bg-muted/50 rounded-lg p-3 space-y-2">
            {([
              ['attributesAccess', 'dialogs.groupInfo.attributesAccess'],
              ['memberAddAccess', 'dialogs.groupInfo.memberAddAccess'],
            ] as const).map(([field, label]) => (
              <div key={field} className="flex items-center justify-between gap-2">
                <span className="text-sm text-muted-foreground">{t(label)}</span>
                <select
                  className="bg-background border rounded-md px-2 py-1 text-sm min-w-0 max-w-[60%]"
                  value={groupInfo[field] ?? 'ADMIN_AND_OWNER'}
                  disabled={accessSaving}
                  onChange={(e) => { void handleAccessChange(field, e.target.value); }}
                  aria-label={t(label)}
                >
                  <option value="OWNER_ONLY">{t('dialogs.groupInfo.accessOwnerOnly')}</option>
                  <option value="ADMIN_AND_OWNER">{t('dialogs.groupInfo.accessAdminAndOwner')}</option>
                  <option value="ALL_MEMBERS">{t('dialogs.groupInfo.accessAllMembers')}</option>
                </select>
              </div>
            ))}
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm text-muted-foreground">{t('dialogs.groupInfo.inviteLinkAccess')}</span>
              <select
                className="bg-background border rounded-md px-2 py-1 text-sm min-w-0 max-w-[60%]"
                value={groupInfo.inviteLinkAccess ?? 'ADMIN_AND_OWNER'}
                disabled={accessSaving}
                onChange={(e) => { void handleAccessChange('inviteLinkAccess', e.target.value); }}
                aria-label={t('dialogs.groupInfo.inviteLinkAccess')}
              >
                <option value="ADMIN_AND_OWNER">{t('dialogs.groupInfo.accessAdminAndOwner')}</option>
                <option value="ALL_MEMBERS">{t('dialogs.groupInfo.accessAllMembers')}</option>
                <option value="DISABLED">{t('dialogs.groupInfo.accessDisabled')}</option>
              </select>
            </div>
          </div>
        </div>
      )}

      {/* Ожидающие приглашения */}
      {pendingMembers.length > 0 && (
        <div className="space-y-1 pt-2">
          <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
            {t('dialogs.groupInfo.pendingMembers')} ({pendingMembers.length})
          </p>
          {pendingMembers.map((pending) => (
            <div
              key={pending.userId}
              className="flex items-center gap-2 rounded-md p-2 bg-muted/40"
            >
              <Hourglass className="h-4 w-4 text-muted-foreground shrink-0" aria-hidden="true" />
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium truncate">{pending.displayName || pending.username}</p>
                <p className="text-xs text-muted-foreground truncate">@{pending.username}</p>
              </div>
              <Button
                variant="ghost"
                size="sm"
                className="text-destructive hover:text-destructive text-xs shrink-0"
                onClick={() => {
                  onConfirm({
                    title: t('dialogs.groupInfo.revokeInvite'),
                    description: t('dialogs.groupInfo.kickDescription', { name: pending.username }),
                    onConfirm: () => {
                      void removeParticipant(chatId, pending.userId).then(() => { onReload(); });
                    },
                  });
                }}
              >
                {t('dialogs.groupInfo.revokeInvite')}
              </Button>
            </div>
          ))}
        </div>
      )}

      {/* Забаненные */}
      {bannedMembers.length > 0 && (
        <div className="space-y-1 pt-2">
          <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide flex items-center gap-1.5">
            <Ban className="h-3.5 w-3.5" aria-hidden="true" />
            {t('dialogs.groupInfo.bannedMembers')} ({bannedMembers.length})
          </p>
          {bannedMembers.map((banned) => (
            <div
              key={banned.userId}
              className="flex items-center gap-2 rounded-md p-2 bg-muted/40"
            >
              <Ban className="h-4 w-4 text-destructive shrink-0" aria-hidden="true" />
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium truncate">@{banned.username}</p>
                {banned.reason && (
                  <p className="text-xs text-muted-foreground truncate">{banned.reason}</p>
                )}
              </div>
              <Button
                variant="ghost"
                size="sm"
                className="text-xs shrink-0"
                onClick={() => {
                  if (!commandBus) return;
                  void sendUnbanParticipant(commandBus, chatId, banned.userId).then(() => {
                    toast.success(t('dialogs.groupInfo.unbanned'));
                    onReload();
                  });
                }}
              >
                {t('dialogs.groupInfo.unban')}
              </Button>
            </div>
          ))}
        </div>
      )}

      {accessSaving && (
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          {t('dialogs.groupInfo.accessUpdated')}
        </div>
      )}
    </>
  );
}
