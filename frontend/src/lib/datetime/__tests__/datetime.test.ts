import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  formatChatListTimestamp,
  formatDateLong,
  formatDateNumeric,
  formatDateShort,
  formatDaySeparator,
  formatPresenceStatus,
  formatRelativeEventDate,
  formatTime,
  formatWeekdayShort,
  getTimeZone,
  isSameLocalDay,
  refreshTimeZone,
  setTimeZoneOverride,
  startOfLocalDay,
} from '@/lib/datetime';

// Детерминизм: пиннинг таймзоны Europe/Moscow (UTC+3, без DST) и явные
// now/today в сценариях. ISO-строки = то, что шлёт сервер (UTC).
const MSK = 'Europe/Moscow';

beforeEach(() => {
  setTimeZoneOverride(MSK);
});

afterEach(() => {
  setTimeZoneOverride(null);
  refreshTimeZone();
});

describe('datetime: автотаймзона', () => {
  it('getTimeZone возвращает непустую зону при автоопределении', () => {
    setTimeZoneOverride(null);
    // 'UTC' — легитимный резолв без TZ в окружении (CI/контейнеры)
    expect(getTimeZone()).toMatch(/^(UTC|[A-Za-z_]+\/[A-Za-z_+-]+)$/);
  });

  it('оверрайд переключает пояс форматирования (автотаймзоны управляемы)', () => {
    const iso = '2026-09-19T11:05:00Z'; // 14:05 MSK, 11:05 UTC
    setTimeZoneOverride(MSK);
    expect(formatTime(iso)).toBe('14:05');
    setTimeZoneOverride('UTC');
    expect(formatTime(iso)).toBe('11:05');
  });

  it('refreshTimeZone сбрасывает кэш детекта (перелёт подхвачен)', () => {
    setTimeZoneOverride(null);
    const first = getTimeZone();
    refreshTimeZone();
    expect(getTimeZone()).toBe(first); // в рамках одного хоста — та же зона
  });
});

describe('datetime: базовые форматы (ru-RU, MSK)', () => {
  const iso = '2026-09-19T11:05:00Z'; // 19 сентября 2026, 14:05 MSK

  it('formatTime — «14:05»', () => {
    expect(formatTime(iso)).toBe('14:05');
    expect(formatTime(new Date(iso))).toBe('14:05');
  });

  it('formatWeekdayShort — «сб» (суббота)', () => {
    expect(formatWeekdayShort(iso)).toBe('сб');
  });

  it('formatDateShort — «19 сент.» (+ год опционально)', () => {
    expect(formatDateShort(iso)).toBe('19 сент.');
    expect(formatDateShort(iso, { withYear: true })).toBe('19 сент. 2026 г.');
  });

  it('formatDateNumeric — «19.09.2026»', () => {
    expect(formatDateNumeric(iso)).toBe('19.09.2026');
  });

  it('formatDateLong — «19 сентября» (+ год опционально)', () => {
    expect(formatDateLong(iso)).toBe('19 сентября');
    expect(formatDateLong(iso, { withYear: true })).toBe('19 сентября 2026 г.');
  });
});

describe('datetime: дневная математика', () => {
  it('isSameLocalDay — границы календарного дня в поясе просмотра', () => {
    // 23:50 MSK 19-го и 00:10 MSK 20-го — разные дни
    expect(isSameLocalDay(
      new Date('2026-09-19T20:50:00Z'),
      new Date('2026-09-19T21:10:00Z'),
    )).toBe(false);
    // 00:10 и 23:50 одного дня MSK
    expect(isSameLocalDay(
      new Date('2026-09-19T00:10:00+03:00'),
      new Date('2026-09-19T23:50:00+03:00'),
    )).toBe(true);
  });

  it('startOfLocalDay — полночь того же дня', () => {
    const d = new Date('2026-09-19T11:05:00Z'); // 14:05 MSK
    const start = startOfLocalDay(d);
    expect(formatTime(start)).toBe('00:00');
    expect(isSameLocalDay(start, d)).toBe(true);
  });
});

describe('datetime: разделители ленты', () => {
  const today = new Date('2026-09-19T12:00:00+03:00');

  it('сегодня → «Сегодня»', () => {
    expect(formatDaySeparator('2026-09-19T08:00:00Z', today)).toBe('Сегодня');
  });

  it('вчера → «Вчера»', () => {
    expect(formatDaySeparator('2026-09-18T20:00:00Z', today)).toBe('Вчера');
  });

  it('давно в этом году → «19 августа» (без года)', () => {
    expect(formatDaySeparator('2026-08-19T00:00:00Z', today)).toBe('19 августа');
  });

  it('в прошлом году → с годом', () => {
    expect(formatDaySeparator('2025-08-19T00:00:00Z', today)).toBe('19 августа 2025 г.');
  });
});

describe('datetime: список чатов', () => {
  const now = new Date('2026-09-19T15:00:00+03:00');

  it('сегодня → время', () => {
    expect(formatChatListTimestamp('2026-09-19T09:30:00Z', now)).toBe('12:30');
  });

  it('в пределах недели → короткий день недели', () => {
    // 16.09.2026 — среда
    expect(formatChatListTimestamp('2026-09-16T10:00:00Z', now)).toBe('ср');
  });

  it('старше недели → компактная дата', () => {
    expect(formatChatListTimestamp('2026-09-01T10:00:00Z', now)).toBe('1 сент.');
  });
});

describe('datetime: статус присутствия', () => {
  const now = new Date('2026-09-19T15:00:00+03:00');

  it('<1 мин → «только что»', () => {
    expect(formatPresenceStatus('2026-09-19T11:59:30Z', now)).toBe('был(а) в сети только что');
  });

  it('минуты → «N мин. назад»', () => {
    expect(formatPresenceStatus('2026-09-19T11:25:00Z', now)).toBe('был(а) в сети 35 мин. назад');
  });

  it('часы → «в 14:05»', () => {
    // 15:00Z − 11:05Z = 3 ч 55 м — корзина часов, не минут
    const later = new Date('2026-09-19T18:00:00+03:00');
    expect(formatPresenceStatus('2026-09-19T11:05:00Z', later)).toBe('был(а) в сети в 14:05');
  });

  it('дни → «N дн. назад»', () => {
    expect(formatPresenceStatus('2026-09-16T11:00:00Z', now)).toBe('был(а) в сети 3 дн. назад');
  });

  it('старше недели → числовая дата', () => {
    expect(formatPresenceStatus('2026-09-01T11:00:00Z', now)).toBe('был(а) в сети 01.09.2026');
  });
});

describe('datetime: относительная дата события', () => {
  const now = new Date('2026-09-19T15:00:00+03:00');

  it('меньше суток → «сегодня»', () => {
    expect(formatRelativeEventDate('2026-09-19T10:00:00Z', now)).toBe('сегодня');
  });

  it('дни → «N дн. назад»', () => {
    expect(formatRelativeEventDate('2026-09-15T10:00:00Z', now)).toBe('4 дн. назад');
  });

  it('недели → «N нед. назад»', () => {
    expect(formatRelativeEventDate('2026-09-05T10:00:00Z', now)).toBe('2 нед. назад');
  });

  it('месяц+ → дата с годом', () => {
    expect(formatRelativeEventDate('2026-08-01T10:00:00Z', now)).toBe('1 авг. 2026 г.');
  });
});
