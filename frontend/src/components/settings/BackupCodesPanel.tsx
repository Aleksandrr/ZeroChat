/**
 * BackupCodesPanel — управление одноразовыми резервными кодами (P0-1).
 *
 * Раздел Настройки → Безопасность: показывает, сколько кодов осталось,
 * позволяет сгенерировать новый набор (аннулируя прежние) и показывает
 * открытый текст кодов РОВНО ОДИН РАЗ — с копированием и скачиванием.
 *
 * @module components/settings/BackupCodesPanel
 */

import { Check, Copy, Download, KeyRound, Loader2, RefreshCw, ShieldAlert } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { toast } from '@/components/ui/toast';
import { t, tPlural } from '@/i18n';
import { generateBackupCodes, getBackupCodesStatus } from '@/services/devices';

export function BackupCodesPanel() {
  const [unused, setUnused] = useState<number | null>(null);
  const [total, setTotal] = useState<number | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isGenerating, setIsGenerating] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [generated, setGenerated] = useState<string[] | null>(null);
  const [copied, setCopied] = useState(false);

  const refreshStatus = useCallback(async () => {
    setIsLoading(true);
    try {
      const status = await getBackupCodesStatus();
      setUnused(status.unused);
      setTotal(status.total);
    } catch {
      setUnused(null);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  const handleGenerate = async () => {
    setIsGenerating(true);
    setConfirmOpen(false);
    try {
      const response = await generateBackupCodes();
      setGenerated(response.codes);
      setCopied(false);
      await refreshStatus();
    } catch {
      toast.error(t('settings.backupCodes.generateFailed'));
    } finally {
      setIsGenerating(false);
    }
  };

  const handleCopyAll = async () => {
    if (!generated) return;
    try {
      await navigator.clipboard.writeText(generated.join('\n'));
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error(t('settings.backupCodes.copyFailed'));
    }
  };

  const handleDownload = () => {
    if (!generated) return;
    const blob = new Blob(
      [`${t('settings.backupCodes.fileHeader')}\n\n${generated.join('\n')}\n`],
      { type: 'text/plain;charset=utf-8' },
    );
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'zerochat-backup-codes.txt';
    link.click();
    URL.revokeObjectURL(url);
  };

  const handleCloseGenerated = () => {
    setGenerated(null);
  };

  return (
    <div className="flex items-center justify-between p-3 rounded-md border border-border">
      <div className="flex items-center gap-3 flex-1 min-w-0 pr-4">
        <div className="w-8 h-8 rounded-full bg-secondary flex items-center justify-center shrink-0">
          <KeyRound className="w-4 h-4 text-secondary-foreground" aria-hidden="true" />
        </div>
        <div className="min-w-0">
          <h4 className="text-sm font-medium">{t('settings.backupCodes.title')}</h4>
          <p className="text-xs text-muted-foreground truncate">
            {isLoading
              ? t('settings.backupCodes.loading')
              : unused !== null && total !== null
                ? tPlural('settings.backupCodes.remaining', unused)
                : t('settings.backupCodes.statusUnavailable')}
          </p>
        </div>
      </div>
      <Button
        variant="outline"
        size="sm"
        className="shrink-0"
        onClick={() => setConfirmOpen(true)}
        disabled={isGenerating}
      >
        {isGenerating ? (
          <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
        ) : (
          <RefreshCw className="w-4 h-4" aria-hidden="true" />
        )}
        {t('settings.backupCodes.generate')}
      </Button>

      {/* Подтверждение регенерации */}
      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t('settings.backupCodes.confirmTitle')}</DialogTitle>
            <DialogDescription>
              {t('settings.backupCodes.confirmDescription')}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmOpen(false)}>
              {t('common.cancel')}
            </Button>
            <Button variant="destructive" onClick={() => void handleGenerate()}>
              {t('settings.backupCodes.confirmAction')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Показ кодов — ровно один раз */}
      <Dialog open={generated !== null} onOpenChange={(open) => { if (!open) handleCloseGenerated(); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t('settings.backupCodes.generatedTitle')}</DialogTitle>
            <DialogDescription>
              {t('settings.backupCodes.generatedDescription')}
            </DialogDescription>
          </DialogHeader>
          <div className="my-2 p-3 rounded-md bg-muted/50 border grid grid-cols-1 sm:grid-cols-2 gap-2">
            {(generated ?? []).map((code) => (
              <code
                key={code}
                className="text-sm font-mono tracking-wider text-center py-1 select-all"
              >
                {code}
              </code>
            ))}
          </div>
          <div className="flex items-start gap-2 p-3 rounded-md border border-destructive/30 bg-destructive/10">
            <ShieldAlert className="w-4 h-4 text-destructive shrink-0 mt-0.5" aria-hidden="true" />
            <p className="text-xs text-destructive">
              {t('settings.backupCodes.warning')}
            </p>
          </div>
          <DialogFooter className="gap-2 sm:gap-0">
            <Button variant="outline" onClick={() => void handleCopyAll()}>
              {copied ? (
                <Check className="w-4 h-4" aria-hidden="true" />
              ) : (
                <Copy className="w-4 h-4" aria-hidden="true" />
              )}
              {copied ? t('settings.backupCodes.copied') : t('settings.backupCodes.copyAll')}
            </Button>
            <Button variant="outline" onClick={handleDownload}>
              <Download className="w-4 h-4" aria-hidden="true" />
              {t('settings.backupCodes.download')}
            </Button>
            <Button onClick={handleCloseGenerated}>
              {t('settings.backupCodes.done')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
