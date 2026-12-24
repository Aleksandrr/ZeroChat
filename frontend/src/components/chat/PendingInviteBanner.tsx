/**
 * PendingInviteBanner — GV2 private groups (feature 2026-12-23).
 *
 * Shown in place of the message composer when the current user was invited
 * to a group and their membership is PENDING: they cannot send messages
 * until they accept (the server gates every write behind
 * isChatParticipant, which requires status ACTIVE).
 */

import { Check, Loader2, X } from 'lucide-react';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { useWebSocketContext } from '@/contexts/WebSocketContext';
import { t } from '@/i18n';

import { sendAcceptInvite, sendDeclineInvite } from './gv2-commands';

interface PendingInviteBannerProps {
  chatId: string;
}

export function PendingInviteBanner({ chatId }: PendingInviteBannerProps) {
  const { commandBus } = useWebSocketContext();
  const [busy, setBusy] = useState<'accept' | 'decline' | null>(null);

  const handleAccept = async () => {
    if (!commandBus) return;
    setBusy('accept');
    try {
      await sendAcceptInvite(commandBus, chatId);
    } catch {
      // Toasts are surfaced by the caller context; reset the spinner.
      setBusy(null);
      return;
    }
    setBusy(null);
  };

  const handleDecline = async () => {
    if (!commandBus) return;
    setBusy('decline');
    try {
      await sendDeclineInvite(commandBus, chatId);
    } catch {
      setBusy(null);
      return;
    }
    setBusy(null);
  };

  return (
    <div className="border-t p-3 bg-primary/5">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <p className="text-sm font-medium">{t('dialogs.groupInfo.pendingTitle')}</p>
          <p className="text-xs text-muted-foreground">
            {t('dialogs.groupInfo.pendingDescription')}
          </p>
        </div>
        <div className="flex gap-2 shrink-0">
          <Button
            size="sm"
            onClick={() => { void handleAccept(); }}
            disabled={busy !== null}
          >
            {busy === 'accept'
              ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              : <Check className="h-4 w-4" aria-hidden="true" />}
            {t('dialogs.groupInfo.acceptInvite')}
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => { void handleDecline(); }}
            disabled={busy !== null}
          >
            {busy === 'decline'
              ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              : <X className="h-4 w-4" aria-hidden="true" />}
            {t('dialogs.groupInfo.declineInvite')}
          </Button>
        </div>
      </div>
    </div>
  );
}
