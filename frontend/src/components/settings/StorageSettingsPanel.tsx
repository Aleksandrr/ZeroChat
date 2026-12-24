/**
 * Панель «Хранилище» в настройках (директива владельца 2026-09-19):
 * девайс = бессрочный склад медиа, квота настраивается ползунком
 * от 1 ГБ до бесконечности с прогрессивным шагом. При заполнении —
 * сначала предупреждение (оранжевая плашка), потом отказ (красная);
 * отправитель получает тост по командной шине.
 *
 * 2026-09-22: + БЛОК «Кеш аватарок» — отдельный от медиа эфемерный кеш
 * (директива владельца): размер + количество + очистка. Кеш и хранилище
 * вложений НЕ пересекаются: разные IndexedDB-базы, разный учёт.
 */

import { HardDrive, Image as ImageIcon, Infinity as InfinityIcon, Loader2, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { t, tPlural } from '@/i18n';
import { clearAvatarCache, getAvatarCacheStats } from '@/lib/avatar/avatar-cache';
import { refreshDeviceStorageUsage } from '@/lib/media/attachment-store';
import {
  computePressure,
  formatStorageBytes,
  getBrowserStorageEstimate,
  QUOTA_STOP_BYTES,
  setDeviceQuotaLimit,
  useDeviceStorageStore,
} from '@/lib/media/device-storage';
import { clearAttachments } from '@/lib/messages/attachments-maintenance';
import { toast } from '@/stores/toast-store';

/** Подписи стопов ползунка («1 ГБ» … «2 ТБ», последний — ∞). */
function stopLabel(stopBytes: number): string {
  return formatStorageBytes(stopBytes);
}

export function StorageSettingsPanel() {
  const usedBytes = useDeviceStorageStore((s) => s.usedBytes);
  const itemCount = useDeviceStorageStore((s) => s.itemCount);
  const limitBytes = useDeviceStorageStore((s) => s.limitBytes);
  const browserQuotaExceeded = useDeviceStorageStore((s) => s.browserQuotaExceeded);

  const [browserEstimate, setBrowserEstimate] = useState<{
    quota: number | null;
    usage: number | null;
    persisted: boolean | null;
  }>({ quota: null, usage: null, persisted: null });
  const [showClearConfirm, setShowClearConfirm] = useState(false);
  const [isClearing, setIsClearing] = useState(false);

  // Кеш аватарок — отдельный от медиа учёт (директива 2026-09-22).
  const [avatarStats, setAvatarStats] = useState<{ bytes: number; count: number } | null>(null);
  const [isClearingAvatars, setIsClearingAvatars] = useState(false);

  useEffect(() => {
    void refreshDeviceStorageUsage();
    void getBrowserStorageEstimate().then(setBrowserEstimate);
    void getAvatarCacheStats().then(setAvatarStats);
  }, []);

  // Индекс ползунка: 0..N-1 — стопы, N — ∞.
  const sliderMax = QUOTA_STOP_BYTES.length; // последний индекс = ∞
  const sliderValue = useMemo(() => {
    if (limitBytes === null) return sliderMax;
    const index = QUOTA_STOP_BYTES.findIndex((s) => s === limitBytes);
    return index === -1 ? 0 : index;
  }, [limitBytes, sliderMax]);

  const pressure = usedBytes !== null ? computePressure(usedBytes, limitBytes) : 'ok';
  const percent =
    usedBytes !== null && limitBytes !== null
      ? Math.min(100, Math.floor((usedBytes / limitBytes) * 100))
      : 0;

  const handleSliderChange = (value: number) => {
    setDeviceQuotaLimit(value >= sliderMax ? null : QUOTA_STOP_BYTES[value]!);
  };

  const handleClear = async () => {
    setShowClearConfirm(false);
    setIsClearing(true);
    try {
      const deleted = await clearAttachments();
      await refreshDeviceStorageUsage();
      toast.success(
        t('storage.clear.success'),
        deleted > 0 ? t('storage.clear.deleted', { count: deleted }) : t('storage.clear.empty'),
      );
    } catch (error) {
      toast.error(t('storage.clear.failed'), error instanceof Error ? error.message : undefined);
    } finally {
      setIsClearing(false);
    }
  };

  const handleClearAvatarCache = async () => {
    setIsClearingAvatars(true);
    try {
      await clearAvatarCache();
      setAvatarStats({ bytes: 0, count: 0 });
      toast.success(t('storage.avatarCache.cleared'));
    } catch (error) {
      toast.error(t('storage.avatarCache.clearFailed'), error instanceof Error ? error.message : undefined);
    } finally {
      setIsClearingAvatars(false);
    }
  };

  const barColor =
    pressure === 'full' || (limitBytes === null && browserQuotaExceeded)
      ? 'bg-destructive'
      : pressure === 'warning'
        ? 'bg-warning'
        : 'bg-primary';

  // Подписи под ползунком — из той же лестницы стопов, что и сам ползунок
  // (индексы лестницы 1 ГБ / 32 ГБ / 512 ГБ / 2 ТБ), чтобы не разъезжались.
  const stopLabels = [
    formatStorageBytes(QUOTA_STOP_BYTES[0]!),
    formatStorageBytes(QUOTA_STOP_BYTES[8]!),
    formatStorageBytes(QUOTA_STOP_BYTES[16]!),
    formatStorageBytes(QUOTA_STOP_BYTES[QUOTA_STOP_BYTES.length - 1]!),
  ];

  return (
    <div className="space-y-4">
      <div>
        <h3 className="text-sm font-semibold">{t('storage.title')}</h3>
        <p className="mt-0.5 text-xs text-muted-foreground">
          {t('storage.description')}
        </p>
      </div>

      {/* Занято / прогресс */}
      <div className="rounded-md border border-border p-3">
        <div className="mb-2 flex items-baseline justify-between gap-2">
          <span className="text-sm font-medium">
            {usedBytes === null ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <>
                {formatStorageBytes(usedBytes)}
                {limitBytes !== null && (
                  <span className="text-muted-foreground"> {t('storage.ofLimit', { limit: formatStorageBytes(limitBytes) })}</span>
                )}
              </>
            )}
          </span>
          <span className="text-xs text-muted-foreground">
            {limitBytes === null ? t('storage.unlimited') : `${percent}%`}
          </span>
        </div>
        <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
          <div
            className={`h-full rounded-full transition-all ${barColor}`}
            style={{ width: `${limitBytes === null ? (browserQuotaExceeded ? 100 : 6) : Math.max(2, percent)}%` }}
          />
        </div>
        <p className="mt-2 text-xs text-muted-foreground">
          {itemCount > 0 && <>{tPlural('storage.itemsInCache', itemCount)}{' '}</>}
          {pressure === 'full' && (
            <span className="text-destructive">
              {t('storage.pressure.full')}
            </span>
          )}
          {pressure === 'warning' && (
            <span className="text-warning">
              {t('storage.pressure.warning')}
            </span>
          )}
          {pressure === 'ok' &&
            (limitBytes === null
              ? browserQuotaExceeded
                ? t('storage.pressure.browserDenied')
                : t('storage.pressure.unlimitedOk')
              : t('storage.pressure.ok'))}
        </p>
      </div>

      {/* Ползунок квоты */}
      <div className="rounded-md border border-border p-3">
        <div className="mb-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <HardDrive className="h-4 w-4 text-muted-foreground" />
            <span className="text-sm font-medium">{t('storage.limitLabel')}</span>
          </div>
          <span className="rounded-md bg-primary/10 px-2 py-0.5 text-sm font-semibold text-primary">
            {limitBytes === null ? (
              <span className="inline-flex items-center gap-1">
                <InfinityIcon className="h-4 w-4" />∞
              </span>
            ) : (
              stopLabel(limitBytes)
            )}
          </span>
        </div>
        <input
          type="range"
          min={0}
          max={sliderMax}
          step={1}
          value={sliderValue}
          onChange={(e) => handleSliderChange(Number(e.target.value))}
          aria-label={t('storage.limitAriaLabel')}
          className="h-2 w-full cursor-pointer appearance-none rounded-full bg-muted accent-primary"
        />
        <div className="mt-1.5 flex justify-between text-[10px] text-muted-foreground">
          {stopLabels.map((label) => (
            <span key={label}>{label}</span>
          ))}
          <span>∞</span>
        </div>
        <p className="mt-2 text-xs text-muted-foreground">
          {t('storage.sliderHint')}
        </p>
      </div>

      {/* Браузерный потолок */}
      <div className="rounded-md border border-border p-3 text-xs text-muted-foreground">
        <p className="mb-1 font-medium text-foreground">{t('storage.browserData.title')}</p>
        {browserEstimate.quota !== null ? (
          <p>
            {t('storage.browserData.quota', {
              quota: formatStorageBytes(browserEstimate.quota),
              usage: formatStorageBytes(browserEstimate.usage ?? 0),
            })}
            {browserEstimate.persisted === true && <> {t('storage.browserData.persisted')}</>}
            {browserEstimate.persisted === false && <> {t('storage.browserData.notPersisted')}</>}
          </p>
        ) : (
          <p>{t('storage.browserData.unavailable')}</p>
        )}
      </div>

      {/* Кеш аватарок — отдельный от медиа эфемерный кеш (директива 2026-09-22).
          Очистка без confirm-диалога: кеш восстанавливается автоматически
          из первых же ответов сервера, потери данных нет. */}
      <div className="rounded-md border border-border p-3">
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2">
            <ImageIcon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <div className="min-w-0">
              <p className="text-sm font-medium">{t('storage.avatarCache.title')}</p>
              <p className="text-xs text-muted-foreground">
                {avatarStats === null ? (
                  <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                ) : avatarStats.count > 0 ? (
                  <>
                    {formatStorageBytes(avatarStats.bytes)} · {tPlural('storage.avatarCache.items', avatarStats.count)}
                  </>
                ) : (
                  t('storage.avatarCache.empty')
                )}
              </p>
            </div>
          </div>
          <Button
            variant="outline"
            size="sm"
            className="shrink-0"
            disabled={isClearingAvatars || avatarStats === null || avatarStats.count === 0}
            onClick={() => void handleClearAvatarCache()}
          >
            {isClearingAvatars ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <Trash2 className="h-4 w-4" aria-hidden="true" />
            )}
            {t('common.clear')}
          </Button>
        </div>
        <p className="mt-2 text-xs text-muted-foreground">
          {t('storage.avatarCache.description')}
        </p>
      </div>

      {/* Очистка */}
      <div className="flex items-center justify-between gap-3 rounded-md border border-destructive/30 bg-destructive/5 p-3">
        <div className="min-w-0">
          <p className="text-sm font-medium">{t('storage.clear.title')}</p>
          <p className="text-xs text-muted-foreground">
            {t('storage.clear.description')}
          </p>
        </div>
        <Button
          variant="destructive"
          size="sm"
          className="shrink-0"
          disabled={isClearing || usedBytes === 0}
          onClick={() => setShowClearConfirm(true)}
        >
          {isClearing ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Trash2 className="h-4 w-4" aria-hidden="true" />}
          {t('common.clear')}
        </Button>
      </div>

      <AlertDialog open={showClearConfirm} onOpenChange={setShowClearConfirm}>
        <AlertDialogContent>
          <AlertDialogTitle>{t('storage.clear.confirmTitle')}</AlertDialogTitle>
          <AlertDialogDescription>
            {t('storage.clear.confirmDescription')}
          </AlertDialogDescription>
          <AlertDialogFooter className="mt-4">
            <AlertDialogCancel disabled={isClearing}>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                void handleClear();
              }}
              disabled={isClearing}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {isClearing && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
              {t('common.clear')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
