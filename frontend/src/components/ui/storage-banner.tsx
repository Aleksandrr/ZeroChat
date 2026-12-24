import { AlertTriangle, Database, HardDrive } from 'lucide-react';
import { useEffect } from 'react';

import { t } from '@/i18n';
import { refreshDeviceStorageUsage } from '@/lib/media/attachment-store';
import {
  computePressure,
  formatStorageBytes,
  useDeviceStorageStore,
} from '@/lib/media/device-storage';

/**
 * Плашка-уведомление о хранилище девайса (директива владельца
 * 2026-09-19): оранжевая — место заканчивается (≥80% квоты), красная —
 * хранилище заполнено, новые вложения не сохраняются. В режиме ∞
 * красная плашка включается только при отказе самого браузера
 * (QuotaExceeded от IndexedDB).
 *
 * Поллит занятость каждые 30 секунд (IDB-проход) + обновляется сразу
 * после смены квоты в настройках.
 */
export function StorageStatusBanner({ onOpenSettings }: { onOpenSettings?: () => void }) {
  const usedBytes = useDeviceStorageStore((s) => s.usedBytes);
  const limitBytes = useDeviceStorageStore((s) => s.limitBytes);
  const browserQuotaExceeded = useDeviceStorageStore((s) => s.browserQuotaExceeded);

  useEffect(() => {
    void refreshDeviceStorageUsage();
    const interval = setInterval(() => void refreshDeviceStorageUsage(), 30_000);
    return () => clearInterval(interval);
  }, []);

  // Квота могла смениться в другой вкладке — слушаем storage-события.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key.startsWith('zerochat:device-storage-quota')) {
        void refreshDeviceStorageUsage();
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  if (usedBytes === null) return null;

  const pressure = computePressure(usedBytes, limitBytes);
  const isFull = pressure === 'full' || (limitBytes === null && browserQuotaExceeded);
  const isWarning = pressure === 'warning' && !isFull;
  if (!isFull && !isWarning) return null;

  const percent = limitBytes !== null ? Math.floor((usedBytes / limitBytes) * 100) : 100;

  return (
    <div
      role="status"
      aria-live="polite"
      className={[
        'flex items-center gap-3 rounded-lg px-4 py-2.5 text-sm font-medium shadow-lg',
        isFull
          ? 'bg-destructive text-destructive-foreground'
          : 'bg-warning text-warning-foreground',
      ].join(' ')}
    >
      {isFull ? (
        <HardDrive className="h-4 w-4 shrink-0" />
      ) : (
        <AlertTriangle className="h-4 w-4 shrink-0" />
      )}
      <div className="min-w-0 flex-1">
        {isFull ? (
          limitBytes === null ? (
            <>{t('storageBanner.fullUnlimited')}</>
          ) : (
            <>
              {t('storageBanner.full', {
                used: formatStorageBytes(usedBytes),
                limit: formatStorageBytes(limitBytes),
              })}
            </>
          )
        ) : (
          <>
            {t('storageBanner.warning', {
              percent,
              used: formatStorageBytes(usedBytes),
              limit: formatStorageBytes(limitBytes!),
            })}
          </>
        )}
      </div>
      {onOpenSettings && (
        <button
          type="button"
          onClick={onOpenSettings}
          className="flex shrink-0 items-center gap-1.5 rounded-md border border-current/30 px-2.5 py-1 text-xs font-semibold transition-colors hover:bg-current/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Database className="h-3.5 w-3.5" />
          {t('storageBanner.configure')}
        </button>
      )}
    </div>
  );
}
