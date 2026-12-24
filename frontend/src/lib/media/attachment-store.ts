/**
 * Attachment store bridge — допуск записей в IDB-кэш вложений по квоте
 * хранилища девайса (директива владельца 2026-09-19).
 *
 * Единственный модуль, который знает ОБОИХ: чистую конфигурацию квоты
 * (device-storage.ts) и сырые IDB-операции (messages/attachments.ts).
 * Разделение исключает цикл импортов attachments → device-storage →
 * attachments.
 *
 *  - refreshDeviceStorageUsage() — измерить занятое (полный проход по
 *    IDB; вызывается поллом баннера/настроек, не на каждую запись);
 *  - canAcceptAttachment(size)   — поместится ли НОВАЯ запись;
 *  - tryReserveAttachment(size)  — резерв места на время in-flight
 *    загрузки (закрывает гонку «проверка → запись»);
 *  - storeAttachmentWithinQuota() — запись с проверкой квоты:
 *    при переполнении бросает MediaStorageFullError, при браузерном
 *    QuotaExceeded поднимает красную плашку (∞-режим).
 */

import {
  MediaStorageFullError,
  useDeviceStorageStore,
} from '@/lib/media/device-storage';
import {
  getStorageInfo,
  hasAttachment,
  storeAttachment,
} from '@/lib/messages/attachments';

// ==================== Usage measurement ====================

/** Измерить занятое место и положить в стор. Полный проход по IDB. */
export async function refreshDeviceStorageUsage(): Promise<void> {
  try {
    const info = await getStorageInfo();
    useDeviceStorageStore.setState({ usedBytes: info.usedBytes, itemCount: info.itemCount });
  } catch {
    // измерение лучшее-усилие: остаёмся на предыдущем значении
  }
}

/** Гарантирует, что usedBytes измерен; возвращает текущее значение. */
async function ensureUsageKnown(): Promise<number> {
  const state = useDeviceStorageStore.getState();
  if (state.usedBytes !== null) return state.usedBytes;
  await refreshDeviceStorageUsage();
  return useDeviceStorageStore.getState().usedBytes ?? 0;
}

// ==================== Admission (write admission) ====================

/**
 * Резерв in-flight записей: закрывает гонку «префетч-проверка → запись»
 * (очередь префетча последовательна, но ручные открытия могут
 * интерливиться с ней).
 */
let reservedBytes = 0;

function reserveBytes(bytes: number): void {
  reservedBytes += bytes;
}

function releaseReservation(bytes: number): void {
  reservedBytes = Math.max(0, reservedBytes - bytes);
}

/** Для тестов. */
export function resetReservationForTests(): void {
  reservedBytes = 0;
}

/** Зарезервировать место (внутренний допуск уже пройден). */
export function reserveAttachmentBytes(bytes: number): void {
  reserveBytes(bytes);
}

/** Освободить резерв после записи/отказа. */
export function releaseAttachmentReservation(bytes: number): void {
  releaseReservation(bytes);
}

/**
 * Поместится ли новая запись размера `sizeBytes` в квоту девайса?
 * Гарантирует, что занятое место измерено (первый вызов платит за
 * полный проход по IDB).
 *
 * Правило: used + reserved + size <= limit (ровно на границе — принимаем,
 * дальше отказ). В режиме ∞ принимает всегда, пока браузер не отказал.
 */
export async function canAcceptAttachment(sizeBytes: number): Promise<boolean> {
  const state = useDeviceStorageStore.getState();
  if (state.limitBytes === null) return !state.browserQuotaExceeded;

  const used = await ensureUsageKnown();
  const limit = useDeviceStorageStore.getState().limitBytes!;
  return used + reservedBytes + sizeBytes <= limit;
}

/**
 * Зарезервировать место под запись, если она помещается. Держит резерв
 * до releaseReservation/фактической записи — повторная проверка не нужна.
 */
export async function tryReserveAttachment(sizeBytes: number): Promise<boolean> {
  if (!(await canAcceptAttachment(sizeBytes))) return false;
  reserveBytes(sizeBytes);
  return true;
}

// ==================== Checked write ====================

/**
 * Записать вложение в IDB-кэш с соблюдением квоты девайса.
 *
 * - Дедуп-хиты (файл уже в кэше) всегда проходят — обновляется только
 *   метка доступа, размер не растёт.
 * - Новая запись сверх лимита → MediaStorageFullError (вызывающий решает,
 *   фатально ли это; префетч/ручное открытие просто не сохраняют файл).
 * - Браузерный QuotaExceeded (возможен и в ∞) → красная плашка +
 *   MediaStorageFullError.
 */
export async function storeAttachmentWithinQuota(
  contentHash: string,
  data: Uint8Array,
): Promise<void> {
  const { limitBytes } = useDeviceStorageStore.getState();

  if (limitBytes !== null) {
    let isDuplicate = false;
    try {
      isDuplicate = await hasAttachment(contentHash);
    } catch {
      // проверка не удалась — пропускаем к записи как раньше
    }
    if (!isDuplicate) {
      const used = await ensureUsageKnown();
      if (used + reservedBytes + data.byteLength > limitBytes) {
        throw new MediaStorageFullError(data.byteLength, limitBytes);
      }
    }
  }

  try {
    await storeAttachment(contentHash, data);
    const store = useDeviceStorageStore.getState();
    store.setBrowserQuotaExceeded(false);
    store.bumpUsage(data.byteLength);
  } catch (error) {
    const name = (error as { name?: string })?.name ?? '';
    if (name === 'QuotaExceededError') {
      useDeviceStorageStore.getState().setBrowserQuotaExceeded(true);
      throw new MediaStorageFullError(data.byteLength, limitBytes ?? Number.POSITIVE_INFINITY);
    }
    throw error;
  }
}
