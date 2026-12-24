/**
 * Юнит-тесты utils/presence-privacy (аудит приватности P1-6):
 * нормализация видимого присутствия на REST-поверхностях.
 */

import { describe, expect, it } from 'vitest';

import {
  presenceVisible,
  visibleLastSeen,
  visibleStatus,
} from '../presence-privacy.js';

describe('presence-privacy', () => {
  const lastSeen = new Date('2026-09-23T10:00:00.000Z');

  it('visibleStatus: нижний регистр для видимых, offline для скрытых', () => {
    expect(visibleStatus({ status: 'ONLINE', showOnlineStatus: true })).toBe('online');
    expect(visibleStatus({ status: 'OFFLINE', showOnlineStatus: null })).toBe('offline');
    expect(visibleStatus({ status: 'AWAY', showOnlineStatus: false })).toBe('offline');
    expect(visibleStatus({ status: 'ONLINE' })).toBe('online'); // флаг не выбран — passthrough
  });

  it('visibleLastSeen: ISO для видимых, null для скрытых (нет оракула визита)', () => {
    expect(visibleLastSeen({ lastSeen, showOnlineStatus: true })).toBe(
      lastSeen.toISOString(),
    );
    expect(visibleLastSeen({ lastSeen, showOnlineStatus: false })).toBeNull();
    expect(visibleLastSeen({ lastSeen: null })).toBeNull();
    expect(visibleLastSeen({})).toBeNull();
  });

  it('presenceVisible: undefined трактуется как видимый (старые селекты)', () => {
    expect(presenceVisible({})).toBe(true); // селект без поля — видимый
    expect(presenceVisible({ showOnlineStatus: false })).toBe(false);
    expect(presenceVisible({ showOnlineStatus: true })).toBe(true);
  });
});
