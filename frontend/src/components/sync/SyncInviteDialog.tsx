/**
 * SyncInviteDialog
 *
 * Dialog shown on existing devices when a new device requests sync.
 * Allows user to accept or reject the sync request.
 */

import { Download, Loader2, Smartphone, X } from 'lucide-react';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { t } from '@/i18n';

export interface SyncInviteData {
  invitingDeviceId: string;
  invitingDeviceName: string;
  timestamp: number;
}

interface SyncInviteDialogProps {
  open: boolean;
  invite: SyncInviteData | null;
  onAccept: () => void;
  onReject: () => void;
  onDismiss: () => void;
  isProcessing?: boolean;
}

export function SyncInviteDialog({
  open,
  invite,
  onAccept,
  onReject,
  onDismiss,
  isProcessing = false,
}: SyncInviteDialogProps) {
  if (!invite) return null;

  const deviceName = invite.invitingDeviceName || t('sync.newDevice');
  const timeAgo = getTimeAgoLabel(invite.timestamp);

  return (
    <Dialog open={open} onOpenChange={(isOpen) => !isOpen && onDismiss()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Smartphone className="h-5 w-5" />
            {t('sync.invite.title')}
          </DialogTitle>
          <DialogDescription>
            {t('sync.invite.description')}
          </DialogDescription>
        </DialogHeader>

        <div className="py-4">
          <div className="flex items-center gap-3 p-3 bg-muted rounded-lg">
            <div className="flex-shrink-0 w-10 h-10 bg-primary/10 rounded-full flex items-center justify-center">
              <Smartphone className="h-5 w-5 text-primary" />
            </div>
            <div className="flex-1 min-w-0">
              <p className="font-medium truncate">{deviceName}</p>
              <p className="text-sm text-muted-foreground">{timeAgo}</p>
            </div>
          </div>

          <p className="mt-4 text-sm text-muted-foreground">
            {t('sync.invite.securityNote')}
          </p>
        </div>

        <DialogFooter className="flex-col sm:flex-row gap-2">
          <Button
            variant="ghost"
            onClick={onDismiss}
            disabled={isProcessing}
            className="sm:order-1"
          >
            {t('sync.invite.notNow')}
          </Button>
          <div className="flex gap-2 sm:order-2">
            <Button
              variant="outline"
              onClick={onReject}
              disabled={isProcessing}
            >
              <X className="h-4 w-4" />
              {t('sync.invite.reject')}
            </Button>
            <Button
              onClick={onAccept}
              disabled={isProcessing}
            >
              {isProcessing ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Download className="h-4 w-4" />
              )}
              {t('sync.invite.allow')}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Метка давности запроса: только что / N мин. назад
 */
function getTimeAgoLabel(timestamp: number): string {
  const seconds = Math.floor((Date.now() - timestamp) / 1000);

  if (seconds < 60) {
    return t('sync.invite.requestedJustNow');
  }

  const minutes = Math.floor(seconds / 60);
  return t('sync.invite.requestedMinutesAgo', { count: minutes });
}

export default SyncInviteDialog;
