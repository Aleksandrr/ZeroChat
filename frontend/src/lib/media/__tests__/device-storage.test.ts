import { beforeEach, describe, expect, it } from 'vitest';

import {
  clampToStop,
  computePressure,
  DEFAULT_QUOTA_BYTES,
  formatStorageBytes,
  getDeviceQuotaLimit,
  QUOTA_STOP_BYTES,
  resetDeviceStorageForTests,
  setDeviceQuotaLimit,
  useDeviceStorageStore,
} from '@/lib/media/device-storage';

beforeEach(() => {
  resetDeviceStorageForTests();
});

describe('device-storage: quota ladder (owner directive 2026-09-19)', () => {
  it('starts at 1 GB and ends at 2 TB with a progressive step', () => {
    expect(QUOTA_STOP_BYTES[0]).toBe(1024 ** 3); // 1 ГБ
    expect(QUOTA_STOP_BYTES).toHaveLength(19);
    expect(QUOTA_STOP_BYTES[QUOTA_STOP_BYTES.length - 1]).toBe(2 * 1024 ** 4); // 2 ТБ

    // Прогрессивный шаг: каждый следующий стоп растёт, но не более чем x2.2
    for (let i = 1; i < QUOTA_STOP_BYTES.length; i++) {
      const prev = QUOTA_STOP_BYTES[i - 1]!;
      const next = QUOTA_STOP_BYTES[i]!;
      expect(next).toBeGreaterThan(prev);
      expect(next / prev).toBeLessThanOrEqual(2.2);
    }
  });

  it('default quota is the minimal stop (1 GB)', () => {
    expect(DEFAULT_QUOTA_BYTES).toBe(QUOTA_STOP_BYTES[0]);
    expect(getDeviceQuotaLimit()).toBe(DEFAULT_QUOTA_BYTES);
  });

  it('persists the chosen limit and the unlimited sentinel in localStorage', () => {
    setDeviceQuotaLimit(QUOTA_STOP_BYTES[4]!);
    expect(getDeviceQuotaLimit()).toBe(QUOTA_STOP_BYTES[4]!);
    expect(useDeviceStorageStore.getState().limitBytes).toBe(QUOTA_STOP_BYTES[4]!);

    setDeviceQuotaLimit(null);
    expect(getDeviceQuotaLimit()).toBeNull();
    expect(useDeviceStorageStore.getState().limitBytes).toBeNull();
  });

  it('clamps arbitrary input to the nearest upper slider stop', () => {
    expect(clampToStop(1)).toBe(1024 ** 3); // 1 байт → 1 ГБ
    expect(clampToStop(1.5 * 1024 ** 3)).toBe(2 * 1024 ** 3); // 1,5 ГБ → 2 ГБ
    expect(clampToStop(Number.MAX_SAFE_INTEGER)).toBe(2 * 1024 ** 4); // потолок
  });

  it('survives garbage in localStorage (private mode / corruption)', () => {
    localStorage.setItem('zerochat:device-storage-quota:v1', 'garbage!');
    expect(getDeviceQuotaLimit()).toBe(DEFAULT_QUOTA_BYTES);
  });
});

describe('device-storage: pressure thresholds (warning → full)', () => {
  const limit = 10 * 1024 ** 3;

  it('ok below 80%', () => {
    expect(computePressure(0, limit)).toBe('ok');
    expect(computePressure(0.79 * limit, limit)).toBe('ok');
  });

  it('warning from 80% up to (but not including) the limit', () => {
    expect(computePressure(0.8 * limit, limit)).toBe('warning');
    expect(computePressure(0.99 * limit, limit)).toBe('warning');
  });

  it('full at 100% and above', () => {
    expect(computePressure(limit, limit)).toBe('full');
    expect(computePressure(limit + 1, limit)).toBe('full');
  });

  it('unlimited mode never warns by usage alone (browser gate is separate)', () => {
    expect(computePressure(Number.MAX_SAFE_INTEGER, null)).toBe('ok');
  });
});

describe('device-storage: formatting', () => {
  it('formats bytes in Russian units', () => {
    expect(formatStorageBytes(0)).toBe('0 Б');
    expect(formatStorageBytes(512)).toBe('512 Б');
    expect(formatStorageBytes(20 * 1024 ** 2)).toBe('20 МБ');
    expect(formatStorageBytes(1.5 * 1024 ** 3)).toBe('1,5 ГБ');
    expect(formatStorageBytes(2 * 1024 ** 4)).toBe('2 ТБ');
  });
});
