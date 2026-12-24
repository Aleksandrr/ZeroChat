/**
 * Device storage — квота хранилища девайса (директива владельца
 * 2026-09-19: «девайс = бессрочный склад; в настройках ползунок по
 * хранилищу от 1 ГБ до бесконечности; при заполнении — сначала
 * предупреждение, потом отказ»).
 *
 * Этот модуль — ЧИСТАЯ конфигурация квоты и UI-состояние (стор):
 * стопы ползунка, persistence в localStorage, уровни давления
 * (ok/warning/full), форматирование, ошибки. Ни одного импорта из
 * lib/messages — измерение IDB и допуск записей живут в
 * lib/media/attachment-store.ts (мост), чтобы не создавать цикл
 * attachments.ts → device-storage.ts → attachments.ts.
 *
 * Модель:
 *  - Девайс (IndexedDB-кэш вложений) — ЕДИНСТВЕННОЕ хранилище медиа;
 *    сервер — транзитный релей (см. media-relay на бэкенде).
 *  - Квота настраивается ПОЛЬЗОВАТЕЛЕМ на каждом девайсе отдельно.
 *  - «Бессрочный склад»: авто-LRU-очистка ОТКЛЮЧЕНА — старые вложения
 *    не выселяются молча. При заполнении новые записи ОТКАЗЫВАЮТСЯ
 *    (attachment-store.storeAttachmentWithinQuota), получатель видит
 *    плашку (оранжевая ≥80%, красная ≥100%), отправитель — тост по
 *    командной шине (media.delivery_refused).
 *
 * Ограничение «∞»: реальный потолок задаёт браузер (navigator.storage);
 * при QuotaExceeded от IDB включается красная плашка и в этом режиме.
 */

import { create } from 'zustand';

import { LOCALE } from '@/i18n';

// ==================== Quota ladder (slider stops) ====================

/** Стопы ползунка, байты. Прогрессивный шаг: 1→2→3→5→8→12→16→24→32→48→
 * 64→96→128→192→256→384→512 ГБ→1 ТБ→2 ТБ, затем ∞ (UNLIMITED). */
export const QUOTA_STOP_BYTES: readonly number[] = [
  1, 2, 3, 5, 8, 12, 16, 24, 32, 48, 64, 96, 128, 192, 256, 384, 512, 1024, 2048,
].map((gb) => gb * 1024 * 1024 * 1024);

/** Сентинел «без ограничения» (последняя позиция ползунка). */
export const UNLIMITED_QUOTA = null;

export type DeviceQuotaLimit = number | typeof UNLIMITED_QUOTA;

const STORAGE_QUOTA_KEY = 'zerochat:device-storage-quota:v1';
const UNLIMITED_SERIALIZED = 'unlimited';

/** Дефолт — минимальный стоп ползунка (1 ГБ). */
export const DEFAULT_QUOTA_BYTES: number = QUOTA_STOP_BYTES[0]!;

// ==================== Errors ====================

/** Новая запись не помещается в квоту хранилища девайса. */
export class MediaStorageFullError extends Error {
  constructor(
    public readonly neededBytes: number,
    public readonly limitBytes: number,
  ) {
    super(
      `Device storage quota exceeded: need ${neededBytes} bytes, limit ${limitBytes} bytes`,
    );
    this.name = 'MediaStorageFullError';
  }
}

// ==================== Quota config (localStorage) ====================

export function getDeviceQuotaLimit(): DeviceQuotaLimit {
  try {
    const raw = localStorage.getItem(STORAGE_QUOTA_KEY);
    if (raw === null) return DEFAULT_QUOTA_BYTES;
    if (raw === UNLIMITED_SERIALIZED) return UNLIMITED_QUOTA;
    const value = Number(raw);
    if (!Number.isFinite(value) || value <= 0) return DEFAULT_QUOTA_BYTES;
    return value;
  } catch {
    return DEFAULT_QUOTA_BYTES;
  }
}

/** Установить лимит (null = ∞). Валидируется по стопам ползунка. */
export function setDeviceQuotaLimit(limit: DeviceQuotaLimit): void {
  const normalized = limit === UNLIMITED_QUOTA ? null : clampToStop(limit);
  try {
    localStorage.setItem(
      STORAGE_QUOTA_KEY,
      normalized === null ? UNLIMITED_SERIALIZED : String(normalized),
    );
  } catch {
    // localStorage недоступен (приватный режим?) — живём с значением сессии
  }
  useDeviceStorageStore.getState().setLimit(normalized);
}

/** Ближайший стоп ползунка сверху (для валидации входа). */
export function clampToStop(bytes: number): number {
  const stop = QUOTA_STOP_BYTES.find((s) => s >= bytes);
  return stop ?? QUOTA_STOP_BYTES[QUOTA_STOP_BYTES.length - 1]!;
}

// ==================== Pressure (warning / full) ====================

export type StoragePressure = 'ok' | 'warning' | 'full';

/** Порог предупреждения: 80% квоты (оранжевая плашка). */
export const STORAGE_WARNING_RATIO = 0.8;

export function computePressure(usedBytes: number, limitBytes: number | null): StoragePressure {
  if (limitBytes === null) return 'ok'; // ∞ — плашки управляются browserQuotaExceeded
  if (usedBytes >= limitBytes) return 'full';
  if (usedBytes >= limitBytes * STORAGE_WARNING_RATIO) return 'warning';
  return 'ok';
}

// ==================== Store (UI state) ====================

interface DeviceStorageState {
  /** Занято в кэше вложений; null — ещё не измеряли. */
  usedBytes: number | null;
  itemCount: number;
  /** Лимит квоты; null = ∞. */
  limitBytes: number | null;
  /** Браузер отказал в записи (QuotaExceeded) даже в режиме ∞. */
  browserQuotaExceeded: boolean;
  /** Оптимистичная правка счётчика после записи/удаления. */
  bumpUsage: (deltaBytes: number) => void;
  setLimit: (limitBytes: number | null) => void;
  setBrowserQuotaExceeded: (value: boolean) => void;
}

export const useDeviceStorageStore = create<DeviceStorageState>((set) => ({
  usedBytes: null,
  itemCount: 0,
  limitBytes: getDeviceQuotaLimit() === UNLIMITED_QUOTA ? null : (getDeviceQuotaLimit() as number),
  browserQuotaExceeded: false,
  bumpUsage: (deltaBytes) => {
    set((state) => ({
      usedBytes: state.usedBytes === null ? null : Math.max(0, state.usedBytes + deltaBytes),
      itemCount: Math.max(0, state.itemCount + (deltaBytes > 0 ? 1 : deltaBytes < 0 ? -1 : 0)),
    }));
  },
  setLimit: (limitBytes) => set({ limitBytes, browserQuotaExceeded: false }),
  setBrowserQuotaExceeded: (value) => set({ browserQuotaExceeded: value }),
}));

// ==================== Formatting ====================

/** Единицы хранения для Intl (§6.4: числа — через Intl, не ручные массивы). */
const STORAGE_UNITS = ['byte', 'kilobyte', 'megabyte', 'gigabyte', 'terabyte'] as const;

/** «512 МБ», «1,5 ГБ», «2 ТБ» — Intl ru-RU, 1 знак после запятой. */
export function formatStorageBytes(bytes: number): string {
  const fmt = (unit: (typeof STORAGE_UNITS)[number], value: number, maxFrac: number) =>
    new Intl.NumberFormat(LOCALE, {
      style: 'unit',
      unit,
      maximumFractionDigits: maxFrac,
    }).format(value);

  if (!Number.isFinite(bytes) || bytes < 0) return fmt('byte', 0, 0);
  const k = 1024;
  let value = bytes;
  let unit = 0;
  while (value >= k && unit < STORAGE_UNITS.length - 1) {
    value /= k;
    unit += 1;
  }
  // Целые и двузначные+ — без дробной части; иначе 1 знак (Intl сам
  // скрывает хвостовые нули — «2» вместо «2,0», как в прежней реализации).
  return fmt(STORAGE_UNITS[unit]!, value, value >= 10 || unit === 0 ? 0 : 1);
}

// ==================== Browser storage helpers ====================

/**
 * Запросить у браузера «persistent storage» — защита IDB-склада от
 * авто-выселения под давлением диска. Best-effort: современные браузеры
 * не показывают промпт, решение принимают по уровню вовлечённости.
 * Вызывается один раз на старте приложения.
 */
export async function requestPersistentStorage(): Promise<boolean> {
  try {
    if (typeof navigator === 'undefined' || !navigator.storage?.persist) return false;
    if (await navigator.storage.persisted()) return true;
    return await navigator.storage.persist();
  } catch {
    return false;
  }
}

/** Оценка браузерного потолка — информативный блок в настройках. */
export async function getBrowserStorageEstimate(): Promise<{
  quota: number | null;
  usage: number | null;
  persisted: boolean | null;
}> {
  try {
    if (typeof navigator === 'undefined' || !navigator.storage?.estimate) {
      return { quota: null, usage: null, persisted: null };
    }
    const estimate = await navigator.storage.estimate();
    const persisted = navigator.storage.persisted ? await navigator.storage.persisted() : null;
    return {
      quota: estimate.quota ?? null,
      usage: estimate.usage ?? null,
      persisted,
    };
  } catch {
    return { quota: null, usage: null, persisted: null };
  }
}

// ==================== Tests ====================

/** Полный сброс состояния модуля между витест-сьютами. */
export function resetDeviceStorageForTests(): void {
  try {
    localStorage.removeItem(STORAGE_QUOTA_KEY);
  } catch {
    // ignore
  }
  useDeviceStorageStore.setState({
    usedBytes: null,
    itemCount: 0,
    limitBytes: DEFAULT_QUOTA_BYTES,
    browserQuotaExceeded: false,
  });
}
