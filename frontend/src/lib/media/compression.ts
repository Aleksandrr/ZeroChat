/**
 * Media compression utilities for ZeroChat-TS — barrel + generic helpers.
 *
 * Decomposed (RULES.md §1.11) from the single 527-line compression.ts into
 * per-media modules; this barrel preserves the stable import surface
 * (`@/lib/media/compression` / `./compression`).
 */
import { LOCALE } from '@/i18n';

export * from './compression-audio';
export * from './compression-image';
export * from './compression-video';

/**
 * Detect media type from file
 */
export function detectMediaType(file: File): 'image' | 'video' | 'audio' | 'file' {
  const mimeType = file.type.toLowerCase();

  if (mimeType.startsWith('image/')) {
    return 'image';
  }

  if (mimeType.startsWith('video/')) {
    return 'video';
  }

  if (mimeType.startsWith('audio/')) {
    return 'audio';
  }

  // Check file extension as fallback
  const extension = file.name.split('.').pop()?.toLowerCase() || '';
  const imageExtensions = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'svg'];
  const videoExtensions = ['mp4', 'webm', 'ogg', 'mov', 'avi', 'mkv'];
  const audioExtensions = ['mp3', 'wav', 'ogg', 'aac', 'flac', 'm4a', 'wma'];

  if (imageExtensions.includes(extension)) {
    return 'image';
  }

  if (videoExtensions.includes(extension)) {
    return 'video';
  }

  if (audioExtensions.includes(extension)) {
    return 'audio';
  }

  return 'file';
}

/**
 * Format bytes to human-readable string.
 *
 * Локализация через Intl (RULES.md §6.4: числа — средствами локализации):
 * ru-RU даёт «512 Б», «19,86 кБ» — единицы CLDR, единые с
 * formatStorageBytes (device-storage.ts).
 */
const BYTE_UNITS = ['byte', 'kilobyte', 'megabyte', 'gigabyte', 'terabyte'] as const;

export function formatBytes(bytes: number, decimals = 2): string {
  if (bytes === 0) {
    return new Intl.NumberFormat(LOCALE, { style: 'unit', unit: 'byte' }).format(0);
  }

  const k = 1024;
  const dm = decimals < 0 ? 0 : decimals;
  const i = Math.min(
    Math.floor(Math.log(bytes) / Math.log(k)),
    BYTE_UNITS.length - 1,
  );

  return new Intl.NumberFormat(LOCALE, {
    style: 'unit',
    unit: BYTE_UNITS[i],
    maximumFractionDigits: dm,
  }).format(bytes / Math.pow(k, i));
}
