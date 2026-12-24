import { BellRing, Check, Clock, Copy, Crown, Hourglass, Link as LinkIcon, Loader2, Pencil, RefreshCw, Settings, Shield, UserCheck, Users, X } from 'lucide-react';
import { lazy, useCallback, useEffect, useState } from 'react';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Separator } from '@/components/ui/separator';
import { toast } from '@/components/ui/toast';
import { useAuth } from '@/contexts';
import { useChat } from '@/contexts/ChatContext';
import { useWebSocketContext } from '@/contexts/WebSocketContext';
import { t, tPlural } from '@/i18n';
import { BASE_PATH } from '@/lib/config/urls';
import { createInviteLink, getGroupInfo, leaveGroup } from '@/services/chat';
import { resetInviteLink, revokeInviteLink } from '@/services/chat-invite-links';
import type { GroupInfo as GroupInfoType, HistoryAccess, UserRole } from '@/types';

import { ChatNotificationSettings } from './ChatNotificationSettings';
import { GroupEditDialog } from './GroupEditDialog';
import { sendAcceptInvite, sendBanParticipant, sendDeclineInvite } from './gv2-commands';

// GV2 (feature 2026-12-23): admin-only sections live in a lazy chunk
// (bundle-budget compensation — the initial bundle must not grow).
const Gv2AdminSections = lazy(() =>
  import('./Gv2AdminSections').then(m => ({ default: m.Gv2AdminSections })),
);
import { GroupMemberItem } from './GroupMemberItem';
import { useGroupParticipants } from './useGroupParticipants';

interface GroupChatInfoProps {
  chatId: string;
  onClose: () => void;
}

const historyAccessLabels: Record<HistoryAccess, string> = {
  ALL: t('dialogs.groupInfo.historyAll'),
  FROM_NOW: t('dialogs.groupInfo.historyFromNow'),
  NONE: t('dialogs.groupInfo.historyNone'),
};

export function GroupChatInfo({ chatId, onClose }: GroupChatInfoProps) {
  const { user } = useAuth();
  const { commandBus: commandBusForGv2 } = useWebSocketContext();
  const { openContactCard, addParticipant, removeParticipant, updateParticipantRole, chats } = useChat();
  // Живой Chat-объект для персональных настроек уведомлений (мьют-флаги
  // обновляются optimistic-апдейтом сразу после chat.mute / chat.unmute).
  const chat = chats.find(c => c.id === chatId) ?? null;

  // Participant management (search / add / remove / role change)
  const {
    showAddParticipant,
    setShowAddParticipant,
    newParticipantUsername,
    setNewParticipantUsername,
    addingParticipant,
    searchingUser,
    foundUser,
    handleSearchUser,
    handleAddParticipant,
    handleRoleChange,
    handleRemoveParticipant,
    setFoundUser,
  } = useGroupParticipants({
    chatId,
    reload: () => void loadGroupInfo(),
    addParticipant,
    removeParticipant,
    updateParticipantRole,
  });
  const [groupInfo, setGroupInfo] = useState<GroupInfoType | null>(null);
  const [loading, setLoading] = useState(true);
  const [copied, setCopied] = useState(false);
  const [creatingLink, setCreatingLink] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [editDialogOpen, setEditDialogOpen] = useState(false);
  // GV2 private groups (feature 2026-12-23)
  const [acceptingInvite, setAcceptingInvite] = useState(false);
  // AlertDialog state — replaces native confirm() for leave / remove actions
  const [confirmDialog, setConfirmDialog] = useState<{
    open: boolean;
    title: string;
    description: string;
    onConfirm: () => void | Promise<void>;
  }>({ open: false, title: '', description: '', onConfirm: () => undefined });

  const loadGroupInfo = useCallback(async () => {
    try {
      const info = await getGroupInfo(chatId);
      setGroupInfo(info);
    } catch (error) {
      console.error('Failed to load group info:', error);
    } finally {
      setLoading(false);
    }
  }, [chatId]);

  useEffect(() => {
    void loadGroupInfo();
  }, [loadGroupInfo]);

  const handleCopyInviteLink = async () => {
    setCreatingLink(true);
    try {
      let code = groupInfo?.inviteCode;
      if (!code) code = (await createInviteLink(chatId, 24)).data.inviteCode;
      if (code) {
        // Полная ссылка: origin + basepath деплоя + /invite/<код>; раньше
        // свежесозданная копировалась как относительный путь (#63).
        const link = `${window.location.origin}${BASE_PATH}invite/${code}`;
        await navigator.clipboard.writeText(link);
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      }
    } catch (error) {
      console.error('Failed to create invite link:', error);
      toast.error(t('common.error'), t('dialogs.groupInfo.copyLinkFailed'));
    } finally {
      setCreatingLink(false);
    }
  };

  const handleLeave = async () => {
    setLeaving(true);
    try {
      await leaveGroup(chatId);
      onClose();
    } catch (error) {
      console.error('Failed to leave group:', error);
      const message = error instanceof Error ? error.message : t('dialogs.groupInfo.leaveFailed');
      toast.error(t('common.error'), message);
    } finally {
      setLeaving(false);
    }
  };

  // ==================== GV2 private groups (feature 2026-12-23) ====================

  const handleAcceptInvite = async () => {
    if (!commandBusForGv2) return;
    setAcceptingInvite(true);
    try {
      await sendAcceptInvite(commandBusForGv2, chatId);
      toast.success(t('dialogs.groupInfo.inviteAccepted'));
      await loadGroupInfo();
    } catch (error) {
      console.error('Failed to accept invite:', error);
      toast.error(t('common.error'), error instanceof Error ? error.message : '');
    } finally {
      setAcceptingInvite(false);
    }
  };

  const handleDeclineInvite = async () => {
    if (!commandBusForGv2) return;
    setAcceptingInvite(true);
    try {
      await sendDeclineInvite(commandBusForGv2, chatId);
      toast.success(t('dialogs.groupInfo.inviteDeclined'));
      onClose();
    } catch (error) {
      console.error('Failed to decline invite:', error);
      toast.error(t('common.error'), error instanceof Error ? error.message : '');
    } finally {
      setAcceptingInvite(false);
    }
  };

  const handleRevokeLink = async () => {
    try {
      await revokeInviteLink(chatId);
      toast.success(t('dialogs.groupInfo.linkRevoked'));
      await loadGroupInfo();
    } catch (error) {
      console.error('Failed to revoke invite link:', error);
      toast.error(t('common.error'), error instanceof Error ? error.message : '');
    }
  };

  const handleResetLink = async () => {
    setCreatingLink(true);
    try {
      await resetInviteLink(chatId, 24);
      toast.success(t('dialogs.groupInfo.linkReset'));
      await loadGroupInfo();
    } catch (error) {
      console.error('Failed to reset invite link:', error);
      toast.error(t('common.error'), error instanceof Error ? error.message : '');
    } finally {
      setCreatingLink(false);
    }
  };



  const currentUserRole = groupInfo?.participants.find(
    p => p.userId === user?.id
  )?.role as UserRole | undefined;

  const isAdmin = currentUserRole === 'OWNER' || currentUserRole === 'ADMIN';

  // ==================== GV2 private groups (feature 2026-12-23) ====================
  const isPendingInvitee = groupInfo?.myStatus === 'PENDING';
  const inviteLinkEnabled = groupInfo?.inviteLinkAccess !== 'DISABLED';
  const canOperateInviteLink =
    inviteLinkEnabled &&
    (groupInfo?.inviteLinkAccess === 'ALL_MEMBERS' || isAdmin);

  if (loading) {
    return (
      <div className="flex items-center justify-center h-full p-4">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (!groupInfo) {
    return (
      <div className="flex flex-col items-center justify-center h-full p-4">
        <p className="text-muted-foreground">{t('dialogs.groupInfo.loadFailed')}</p>
      </div>
    );
  }

  // Reload group info after a successful edit (called from GroupEditDialog).
  const handleEditSaved = () => {
    void loadGroupInfo();
  };

  // Role change via command bus — invoked by GroupMemberItem dropdown.

  // Remove a participant via command bus.

  // Add a participant via command bus (after a user-search step).

  return (
    <div className="flex flex-col h-full">
      {/* Заголовок — pencil opens the edit dialog for admins */}
      <div className="p-4 border-b">
        <div className="flex items-center gap-3">
          <Avatar className="h-14 w-14">
            <AvatarImage src={groupInfo.avatar} alt={groupInfo.name} />
            <AvatarFallback className="bg-primary/10 text-primary text-lg">
              {groupInfo.name.charAt(0).toUpperCase()}
            </AvatarFallback>
          </Avatar>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="font-semibold text-lg truncate">{groupInfo.name}</h2>
              {isAdmin && (
                <button
                  onClick={() => setEditDialogOpen(true)}
                  className="text-muted-foreground hover:text-foreground transition-colors shrink-0"
                  title={t('dialogs.groupInfo.edit')}
                  aria-label={t('dialogs.groupInfo.editGroup')}
                >
                  <Pencil className="h-4 w-4" />
                </button>
              )}
            </div>
            <p className="text-sm text-muted-foreground">
              {/* U6: proper Russian pluralization for participant count */}
              {tPlural('dialogs.membersCount', groupInfo.participants.length)}
            </p>
            {groupInfo.description && (
              <p className="text-xs text-muted-foreground mt-1 line-clamp-2">{groupInfo.description}</p>
            )}
          </div>
          {/* Закрытие панели: на мобайле хедер чата некликабелен —
              без X панель-оверлей не закрыть (десктопу тоже удобнее,
              паттерн закрытия в углу — §6.2/design.md) */}
          <button
            onClick={onClose}
            className="shrink-0 self-start rounded-xs p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
            aria-label={t('common.close')}
          >
            <X className="h-5 w-5" />
          </button>
        </div>
      </div>

      <ScrollArea className="flex-1">
        <div className="p-4 space-y-4">
          {/* GV2: баннер ожидающего приглашения */}
          {isPendingInvitee && (
            <div className="rounded-lg border border-primary/40 bg-primary/5 p-3 space-y-3">
              <div className="flex items-start gap-2">
                <Hourglass className="h-4 w-4 text-primary mt-0.5 shrink-0" aria-hidden="true" />
                <div className="min-w-0">
                  <p className="text-sm font-medium">{t('dialogs.groupInfo.pendingTitle')}</p>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    {t('dialogs.groupInfo.pendingDescription')}
                  </p>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <Button
                  size="sm"
                  onClick={() => { void handleAcceptInvite(); }}
                  disabled={acceptingInvite}
                >
                  {acceptingInvite
                    ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    : <UserCheck className="h-4 w-4" aria-hidden="true" />}
                  {t('dialogs.groupInfo.acceptInvite')}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => { void handleDeclineInvite(); }}
                  disabled={acceptingInvite}
                >
                  {t('dialogs.groupInfo.declineInvite')}
                </Button>
              </div>
            </div>
          )}

          {/* Настройки группы */}
          <div className="space-y-3">
            <h3 className="text-sm font-medium flex items-center gap-2">
              <Settings className="h-4 w-4" />
              {t('dialogs.groupInfo.settings')}
            </h3>

            <div className="bg-muted/50 rounded-lg p-3 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-sm text-muted-foreground flex items-center gap-2">
                  <Shield className="h-4 w-4" />
                  {t('dialogs.groupInfo.approvalRequired')}
                </span>
                <Badge variant={groupInfo.requireApproval ? 'default' : 'secondary'}>
                  {groupInfo.requireApproval ? t('common.yes') : t('common.no')}
                </Badge>
              </div>

              <div className="flex items-center justify-between">
                <span className="text-sm text-muted-foreground flex items-center gap-2">
                  <Clock className="h-4 w-4" />
                  {t('dialogs.groupInfo.chatHistory')}
                </span>
                <span className="text-sm">
                  {historyAccessLabels[groupInfo.historyAccess] ?? groupInfo.historyAccess}
                </span>
              </div>

              <div className="flex items-center justify-between">
                <span className="text-sm text-muted-foreground flex items-center gap-2">
                  <Crown className="h-4 w-4" />
                  {t('dialogs.groupInfo.creator')}
                </span>
                <span className="text-sm">
                  {groupInfo.createdBy.username}
                </span>
              </div>
            </div>
          </div>

          <Separator />

          {/* Ссылка-приглашение */}
          <div className="space-y-3">
            <h3 className="text-sm font-medium flex items-center gap-2">
              <LinkIcon className="h-4 w-4" />
              {t('dialogs.groupInfo.invite')}
            </h3>

            {!inviteLinkEnabled ? (
              <p className="text-xs text-muted-foreground">
                {t('dialogs.groupInfo.linkDisabled')}
              </p>
            ) : (
              <div className="space-y-2">
                <Button
                  variant="outline"
                  className="w-full justify-start"
                  onClick={handleCopyInviteLink}
                  disabled={creatingLink}
                >
                  {creatingLink ? (
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  ) : copied ? (
                    <Check className="h-4 w-4 text-success" aria-hidden="true" />
                  ) : (
                    <Copy className="h-4 w-4" aria-hidden="true" />
                  )}
                  {copied ? t('messages.copied') : t('dialogs.groupInfo.copyLink')}
                </Button>
                {canOperateInviteLink && (
                  <div className="grid grid-cols-2 gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => { void handleRevokeLink(); }}
                      disabled={!groupInfo.inviteCode}
                    >
                      <X className="h-4 w-4" aria-hidden="true" />
                      {t('dialogs.groupInfo.revokeLink')}
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => { void handleResetLink(); }}
                      disabled={creatingLink}
                    >
                      <RefreshCw className="h-4 w-4" aria-hidden="true" />
                      {t('dialogs.groupInfo.resetLink')}
                    </Button>
                  </div>
                )}
              </div>
            )}
          </div>


          <Separator />

          {/* Уведомления (персональные, feature: notifications/mutes) */}
          {chat && (
            <div className="space-y-3">
              <h3 className="text-sm font-medium flex items-center gap-2">
                <BellRing className="h-4 w-4" />
                {t('dialogs.groupInfo.notifications')}
              </h3>
              <ChatNotificationSettings chat={chat} />
            </div>
          )}

          <Separator />

          {/* Участники */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-medium flex items-center gap-2">
                <Users className="h-4 w-4" />
                {t('dialogs.groupInfo.members', { count: groupInfo.participants.length })}
              </h3>
              {isAdmin && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setShowAddParticipant(true)}
                  className="text-xs"
                >
                  + {t('dialogs.groupInfo.addMember')}
                </Button>
              )}
            </div>

            <div className="space-y-1">
              {groupInfo.participants.map((participant) => (
                <GroupMemberItem
                  key={participant.userId}
                  participant={participant}
                  isCurrentUser={participant.userId === user?.id}
                  isAdmin={isAdmin}
                  canChangeRoles={currentUserRole === 'OWNER' && participant.role !== 'OWNER' && participant.userId !== user?.id}
                  canRemove={
                    // Итерация #56: исключать могут OWNER (всех, кроме себя и
                    // овнера) и ADMIN/MODERATOR (только MEMBER) — лестница
                    // зеркалит серверную canRemoveParticipant. UI-пробел:
                    // раньше кнопку видел только OWNER, хотя сервер разрешал
                    // исключение и админам.
                    participant.userId !== user?.id
                    && participant.role !== 'OWNER'
                    && (currentUserRole === 'OWNER'
                      || ((currentUserRole === 'ADMIN' || currentUserRole === 'MODERATOR')
                        && participant.role === 'MEMBER'))
                  }
                  // GV2 (feature 2026-12-23): бан по той же лестнице, что
                  // исключение (серверная canBanParticipant).
                  canBan={
                    participant.userId !== user?.id
                    && participant.role !== 'OWNER'
                    && (currentUserRole === 'OWNER'
                      || ((currentUserRole === 'ADMIN' || currentUserRole === 'MODERATOR')
                        && participant.role === 'MEMBER'))
                  }
                  onRoleChange={(role: UserRole) => {
                    void handleRoleChange(participant.userId, role);
                  }}
                  onRemove={() => {
                    // P0-9: AlertDialog replaces native confirm()
                    setConfirmDialog({
                      open: true,
                      title: t('dialogs.groupInfo.kickTitle'),
                      description: t('dialogs.groupInfo.kickDescription', { name: participant.username }),
                      onConfirm: () => { void handleRemoveParticipant(participant.userId); },
                    });
                  }}
                  onBan={() => {
                    setConfirmDialog({
                      open: true,
                      title: t('dialogs.groupInfo.banTitle'),
                      description: t('dialogs.groupInfo.banDescription', { name: participant.username }),
                      onConfirm: () => {
                        if (!commandBusForGv2) return;
                        void sendBanParticipant(commandBusForGv2, chatId, participant.userId)
                          .then(() => { void loadGroupInfo(); });
                      },
                    });
                  }}
                  onOpenContactCard={openContactCard}
                />
              ))}
            </div>

            {/* GV2 admin sections (access controls / pending / bans) —
                lazy chunk: admins only (bundle-budget compensation). */}
            {isAdmin && (
              <Gv2AdminSections
                chatId={chatId}
                groupInfo={groupInfo}
                currentUserRole={currentUserRole}
                onReload={() => { void loadGroupInfo(); }}
                onConfirm={(d) => {
                  setConfirmDialog({
                    open: true,
                    title: d.title,
                    description: d.description,
                    onConfirm: d.onConfirm,
                  });
                }}
              />
            )}
          </div>
        </div>
      </ScrollArea>

      {/* Dialog: Edit Group (name/avatar/description) */}
      <GroupEditDialog
        open={editDialogOpen}
        onOpenChange={setEditDialogOpen}
        chatId={chatId}
        groupInfo={groupInfo}
        onSaved={handleEditSaved}
      />

      {/* Dialog: Add Participant — план 005 D2: настоящий Dialog-примитив
          вместо самописного fixed-div (focus-trap, Esc, aria-роли из Radix) */}
      <Dialog open={showAddParticipant} onOpenChange={setShowAddParticipant}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t('dialogs.groupInfo.addMemberTitle')}</DialogTitle>
            <DialogDescription className="sr-only">
              {t('dialogs.groupInfo.addMemberTitle')}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            <FormField htmlFor="new-participant-username" label={t('dialogs.groupInfo.usernameLabel')}>
              <div className="flex gap-2">
                <Input
                  id="new-participant-username"
                  value={newParticipantUsername}
                  onChange={(e) => setNewParticipantUsername(e.target.value)}
                  placeholder="username"
                  className="flex-1"
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      void handleSearchUser();
                    }
                  }}
                />
                <Button
                  onClick={handleSearchUser}
                  disabled={!newParticipantUsername.trim() || searchingUser}
                  variant="outline"
                >
                  {searchingUser && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                  {t('common.find')}
                </Button>
              </div>
            </FormField>

            {foundUser && (
              <div className="flex items-center gap-3 p-3 border rounded-lg">
                <div className="w-10 h-10 rounded-full bg-muted flex items-center justify-center">
                  <span className="text-sm font-medium">
                    {foundUser.username.charAt(0).toUpperCase()}
                  </span>
                </div>
                <div className="flex-1">
                  <p className="font-medium text-sm">{foundUser.username}</p>
                  <p className="text-xs text-muted-foreground">
                    {foundUser.displayName || foundUser.username}
                  </p>
                </div>
                <Button
                  onClick={handleAddParticipant}
                  disabled={addingParticipant}
                  size="sm"
                >
                  {addingParticipant && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                  {t('dialogs.groupInfo.addMember')}
                </Button>
              </div>
            )}
          </div>

          <DialogFooter>
            <Button
              variant="ghost"
              onClick={() => {
                setShowAddParticipant(false);
                setNewParticipantUsername('');
                setFoundUser(null);
              }}
            >
              {t('common.cancel')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Кнопка выхода */}
      <div className="p-4 border-t">
        <Button
          variant="destructive"
          className="w-full"
          onClick={() => {
            // P0-9: AlertDialog replaces native confirm()
            setConfirmDialog({
              open: true,
              title: t('dialogs.groupInfo.leaveTitle'),
              description: t('dialogs.groupInfo.leaveDescription'),
              onConfirm: () => { void handleLeave(); },
            });
          }}
          disabled={leaving}
        >
          {leaving && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
          {t('dialogs.groupInfo.leave')}
        </Button>
      </div>

      {/* AlertDialog — заменяет native confirm() для leave/remove */}
      <AlertDialog
        open={confirmDialog.open}
        onOpenChange={(open) => setConfirmDialog(prev => ({ ...prev, open }))}
      >
        <AlertDialogContent>
          <AlertDialogTitle>{confirmDialog.title}</AlertDialogTitle>
          <AlertDialogDescription>{confirmDialog.description}</AlertDialogDescription>
          <AlertDialogFooter className="mt-4">
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                const fn = confirmDialog.onConfirm;
                setConfirmDialog(prev => ({ ...prev, open: false }));
                void fn();
              }}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {t('common.confirm')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
