/**
 * SyncProgress
 *
 * Shows sync progress on the new device (receiving history)
 * and on the donor device (sending history).
 */

import {
  CheckCircle2,
  Clock,
  Download,
  Loader2,
  RefreshCw,
  Smartphone,
  Upload,
  Users,
  XCircle,
} from 'lucide-react';
import type { ReactNode } from 'react';

import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { t, tPlural } from '@/i18n';
import type { SyncStatus } from '@/lib/sync';

interface StatusContent {
  icon: ReactNode;
  title: string;
  description: string;
  progress?: { current: number; total: number } | undefined;
  showRetry?: boolean;
}

interface SyncProgressProps {
  status: SyncStatus;
  onRetry?: () => void;
  onDismiss?: () => void;
  isDonor?: boolean; // true if this device is sending history
  donorDeviceName?: string;
}

export function SyncProgress({
  status,
  onRetry,
  onDismiss,
  isDonor = false,
  donorDeviceName,
}: SyncProgressProps) {
  const {
    isSyncing: _isSyncing,
    invitePhase,
    transferPhase,
    transferProgress,
    error,
    donorDeviceName: statusDonorName,
  } = status;

  const displayDonorName =
    donorDeviceName || statusDonorName || t('sync.deviceFallback');

  // Don't render if idle
  if (invitePhase === 'idle' && transferPhase === 'idle' && !error) {
    return null;
  }

  // Get status icon and text based on current state
  const getStatusContent = (): StatusContent | null => {
    // Invite phase states
    if (invitePhase === 'inviting') {
      return {
        icon: <Loader2 className="h-5 w-5 animate-spin text-primary" />,
        title: t('sync.progress.searching'),
        description: t('sync.progress.searchingDesc'),
      };
    }

    if (invitePhase === 'waiting') {
      return {
        icon: <Clock className="h-5 w-5 text-warning" />,
        title: t('sync.progress.waiting'),
        description: t('sync.progress.waitingDesc'),
      };
    }

    if (invitePhase === 'accepted') {
      return {
        icon: <Users className="h-5 w-5 text-success" />,
        title: t('sync.progress.connected', { name: displayDonorName }),
        description: t('sync.progress.starting'),
      };
    }

    if (invitePhase === 'no_devices') {
      return {
        icon: <XCircle className="h-5 w-5 text-destructive" />,
        title: t('sync.progress.noDevices'),
        description: t('sync.progress.noDevicesDesc'),
        showRetry: true,
      };
    }

    if (invitePhase === 'timeout') {
      return {
        icon: <XCircle className="h-5 w-5 text-destructive" />,
        title: t('sync.progress.timeout'),
        description: t('sync.progress.timeoutDesc'),
        showRetry: true,
      };
    }

    if (invitePhase === 'rejected') {
      return {
        icon: <XCircle className="h-5 w-5 text-destructive" />,
        title: t('sync.progress.rejected'),
        description: t('sync.progress.rejectedDesc'),
        showRetry: true,
      };
    }

    // Transfer phase states
    if (transferPhase === 'preparing') {
      return {
        icon: <Loader2 className="h-5 w-5 animate-spin text-primary" />,
        title: isDonor
          ? t('sync.progress.preparingDonor')
          : t('sync.progress.preparingReceiver'),
        description: isDonor
          ? t('sync.progress.preparingDonorDesc')
          : t('sync.progress.preparingReceiverDesc'),
      };
    }

    if (transferPhase === 'sending') {
      return {
        icon: <Upload className="h-5 w-5 text-primary" />,
        title: t('sync.progress.sending'),
        description: t('sync.progress.transferringTo', { name: displayDonorName }),
        progress: transferProgress ?? undefined,
      };
    }

    if (transferPhase === 'receiving') {
      return {
        icon: <Download className="h-5 w-5 text-primary" />,
        title: t('sync.progress.receiving'),
        description: t('sync.progress.loadingFrom', { name: displayDonorName }),
        progress: transferProgress ?? undefined,
      };
    }

    if (transferPhase === 'done') {
      return {
        icon: <CheckCircle2 className="h-5 w-5 text-success" />,
        title: t('sync.progress.done'),
        description: t('sync.progress.doneDesc'),
        progress: { current: 100, total: 100 },
      };
    }

    if (transferPhase === 'error' || error) {
      return {
        icon: <XCircle className="h-5 w-5 text-destructive" />,
        title: t('sync.progress.failed'),
        description: error || t('sync.progress.failedFallback'),
        showRetry: true,
      };
    }

    return null;
  };

  const content = getStatusContent();
  if (!content) return null;

  const progressPercent = content.progress
    ? Math.round((content.progress.current / content.progress.total) * 100)
    : 0;

  return (
    <Card className="w-full">
      <CardHeader>
        <CardTitle className="text-sm font-medium flex items-center gap-2">
          <Smartphone className="h-4 w-4" />
          {t('sync.progress.title')}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex items-start gap-3">
          {content.icon}
          <div className="flex-1 min-w-0">
            <p className="font-medium text-sm">{content.title}</p>
            <p className="text-xs text-muted-foreground">{content.description}</p>
          </div>
        </div>

        {content.progress && (
          <div className="space-y-1">
            <Progress
              value={progressPercent}
              className="h-2"
              aria-label={t('sync.progress.title')}
            />
            <p className="text-xs text-muted-foreground text-right">
              {tPlural('sync.progress.messages', content.progress.total, {
                current: content.progress.current,
              })}
            </p>
          </div>
        )}

        {content.showRetry && onRetry && (
          <Button
            variant="outline"
            size="sm"
            onClick={onRetry}
            className="w-full"
          >
            <RefreshCw className="h-4 w-4 mr-2" />
            {t('sync.progress.retry')}
          </Button>
        )}

        {content.showRetry && onDismiss && (
          <Button
            variant="ghost"
            size="sm"
            onClick={onDismiss}
            className="w-full"
          >
            {t('sync.progress.dismiss')}
          </Button>
        )}
      </CardContent>
    </Card>
  );
}

export default SyncProgress;
