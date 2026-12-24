/**
 * Сервис дат и времени ZeroChat (RULES.md §6.4: даты/числа — только через
 * Intl; директива владельца 2026-09-19: единый сервис + автотаймзоны).
 *
 * АВТОТАЙМЗОНЫ: все форматтеры рендерят в таймзоне пользователя, которая
 * определяется автоматически (Intl.resolvedOptions) и переопределяется:
 *   - не чаще раза в 30 с (TTL-кэш детекта — резолв дешёвый, но не бесплатный);
 *   - мгновенно при возврате на вкладку (visibilitychange/focus — перелёт
 *     со сменой пояса подхватывается без перезагрузки).
 * Ручной оверрайд (сеты/тесты) — setTimeZoneOverride().
 *
 * ЕДИНАЯ ТОЧКА ФОРМАТИРОВАНИЯ: компоненты НЕ вызывают toLocale* напрямую —
 * только этот сервис. Фразы («был(а) в сети…», «Сегодня» и т.п.) идут через
 * словарь i18n (никаких конкатенций, §6.4), числа дат — Intl.
 *
 * Сервер шлёт ISO-строки (UTC) — new Date(iso) даёт верный момент времени,
 * дальше всё форматирование локально. Храним/передаём только ISO;
 * отображаем только через этот модуль.
 */

import { t } from '@/i18n';

export const DATE_LOCALE = 'ru-RU';

/** TTL авто-детекта таймзоны: чаще — нет смысла, реже — тормозим перелёты. */
const TZ_TTL_MS = 30_000;
const FORMATTER_CACHE_LIMIT = 128;

// ==================== Автотаймзона ====================

let tzOverride: string | null = null;
let tzDetected: { tz: string; at: number } | null = null;

function detectTimeZone(): string {
  if (tzDetected && Date.now() - tzDetected.at < TZ_TTL_MS) {
    return tzDetected.tz;
  }
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  tzDetected = { tz, at: Date.now() };
  return tz;
}

/** Текущая таймзона: оверрайд ?? автодетект (TTL + события вкладки). */
export function getTimeZone(): string {
  return tzOverride ?? detectTimeZone();
}

/**
 * Ручной оверрайд таймзоны (тесты; будущие настройки «показывать в TZ»).
 * null — вернуться к автоопределению.
 */
export function setTimeZoneOverride(tz: string | null): void {
  tzOverride = tz;
}

/** Сбросить кэш автодетекта (следующий вызов переопределит заново). */
export function refreshTimeZone(): void {
  tzDetected = null;
}

// Перелёт без перезагрузки: подхватываем пояс при возврате на вкладку.
// Слушатели на module-scope, один раз; в воркерах/SSR просто нет —
// typeof-гарды. Форматтеры пересоздаются лениво по ключу с новой TZ.
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refreshTimeZone();
  });
}
if (typeof window !== 'undefined') {
  window.addEventListener('focus', refreshTimeZone);
}

// ==================== Кэш форматтеров ====================

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function formatter(options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const tz = getTimeZone();
  const key = `${DATE_LOCALE}|${tz}|${JSON.stringify(options)}`;
  let fmt = formatterCache.get(key);
  if (!fmt) {
    if (formatterCache.size >= FORMATTER_CACHE_LIMIT) {
      formatterCache.clear(); // редкий случай: смена пояса/набора опций
    }
    fmt = new Intl.DateTimeFormat(DATE_LOCALE, { ...options, timeZone: tz });
    formatterCache.set(key, fmt);
  }
  return fmt;
}

/** Низкоуровневое форматирование (для экзотических случаев). */
export function formatWith(
  date: DateInput,
  options: Intl.DateTimeFormatOptions,
): string {
  return formatter(options).format(toDate(date));
}

/** Вход сервисных функций: Date | ISO-строка | epoch-миллисекунды. */
export type DateInput = Date | string | number;

function toDate(date: DateInput): Date {
  return date instanceof Date ? date : new Date(date);
}

// ==================== Базовые форматы ====================

/** «14:05» — время сообщения/события. */
export function formatTime(date: DateInput): string {
  return formatWith(date, { hour: '2-digit', minute: '2-digit' });
}

/** «сб» — короткое имя дня недели. */
export function formatWeekdayShort(date: DateInput): string {
  return formatWith(date, { weekday: 'short' });
}

/** «19 сент.» / с годом «19 сент. 2026» — компактная дата. */
export function formatDateShort(
  date: DateInput,
  opts?: { withYear?: boolean },
): string {
  return formatWith(date, {
    day: 'numeric',
    month: 'short',
    ...(opts?.withYear ? { year: 'numeric' } : {}),
  });
}

/** «19.09.2026» — числовая дата. */
export function formatDateNumeric(date: DateInput): string {
  return formatWith(date, {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
}

/** «19 сентября» / «19 сентября 2026 г.» — длинная дата. */
export function formatDateLong(
  date: DateInput,
  opts?: { withYear?: boolean },
): string {
  return formatWith(date, {
    day: 'numeric',
    month: 'long',
    ...(opts?.withYear ? { year: 'numeric' } : {}),
  });
}

// ==================== Локальная дневная математика ====================

const DAY_KEY_OPTS: Intl.DateTimeFormatOptions = {
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
};

// en-CA даёт ISO-подобный «YYYY-MM-DD» — идеальный ключ группировки.
// Отдельный кэш (не общий formatter()): другая локаль, горячий путь —
// по одному вызову на каждое сообщение ленты при построении сепараторов.
let dayKeyFmt: { tz: string; fmt: Intl.DateTimeFormat } | null = null;

function dayKeyFormatter(): Intl.DateTimeFormat {
  const tz = getTimeZone();
  if (!dayKeyFmt || dayKeyFmt.tz !== tz) {
    dayKeyFmt = {
      tz,
      fmt: new Intl.DateTimeFormat('en-CA', {
        ...DAY_KEY_OPTS,
        timeZone: tz,
      }),
    };
  }
  return dayKeyFmt.fmt;
}

/** Календарный ключ дня «2026-09-19» в поясе ПРОСМОТРА (группировка ленты). */
export function localDayKey(date: DateInput): string {
  return dayKeyFormatter().format(toDate(date));
}

/** Календарный ключ дня в поясе ПРОСМОТРА (не системном поясе рантайма). */
function dayKey(date: Date): string {
  return dayKeyFormatter().format(date);
}

/** Один и тот же календарный день в таймзоне просмотра. */
export function isSameLocalDay(a: Date, b: Date): boolean {
  return dayKey(a) === dayKey(b);
}

/** Смещение зоны в момент date (мс), чисто через Intl — без Date.parse зон. */
function tzOffsetMs(tz: string, date: Date): number {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const parts = dtf.formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((p) => p.type === type)?.value ?? '0');
  const asUTC = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    get('hour') % 24,
    get('minute'),
    get('second'),
  );
  return asUTC - date.getTime();
}

/**
 * Полночь (00:00) календарного дня date в поясе просмотра. Двухпроходно:
 * на границе DST смещение полночи может отличаться от текущего.
 */
export function startOfLocalDay(date: DateInput): Date {
  const d = toDate(date);
  const [y, m, day] = localDayKey(d).split('-').map(Number);
  const utcMidnight = Date.UTC(y!, m! - 1, day!);
  let ts = utcMidnight - tzOffsetMs(getTimeZone(), d);
  ts = utcMidnight - tzOffsetMs(getTimeZone(), new Date(ts));
  return new Date(ts);
}

// ==================== Составные сценарии UI ====================

/**
 * Разделитель ленты сообщений: «Сегодня» / «Вчера» / «19 сентября» /
 * «19 сентября 2026 г.» (год — только если не совпадает с текущим).
 */
export function formatDaySeparator(
  date: DateInput,
  today: Date = new Date(),
): string {
  const d = toDate(date);
  if (isSameLocalDay(d, today)) return t('date.today');
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  if (isSameLocalDay(d, yesterday)) return t('date.yesterday');
  const withYear = d.getFullYear() !== today.getFullYear();
  return formatDateLong(d, { withYear });
}

/**
 * Таймштамп списка чатов: сегодня → «14:05», в пределах недели →
 * «сб», старше → «19 сент.» (семантика прежняя, локаль и пояс — единые).
 */
export function formatChatListTimestamp(
  date: DateInput,
  now: Date = new Date(),
): string {
  const d = toDate(date);
  if (isSameLocalDay(d, now)) return formatTime(d);
  const diffDays = Math.floor((now.getTime() - d.getTime()) / 86_400_000);
  if (diffDays < 7) return formatWeekdayShort(d);
  return formatDateShort(d);
}

/**
 * Статус присутствия («был(а) в сети…») — единая лестница для шапки чата,
 * карточки участника группы и списка устройств:
 * <1 мин → «только что»; <60 мин → «N мин. назад»; <24 ч → «в 14:05»;
 * <7 дн → «N дн. назад»; иначе → «19.09.2026».
 */
export function formatPresenceStatus(
  date: DateInput,
  now: Date = new Date(),
): string {
  const d = toDate(date);
  const diffMs = now.getTime() - d.getTime();
  const minutes = Math.floor(diffMs / 60_000);
  if (minutes < 1) return t('presence.lastSeenJustNow');
  if (minutes < 60) return t('presence.lastSeenMinutesAgo', { count: minutes });
  const hours = Math.floor(diffMs / 3_600_000);
  if (hours < 24) return t('presence.lastSeenTodayAt', { time: formatTime(d) });
  const days = Math.floor(diffMs / 86_400_000);
  if (days < 7) return t('presence.lastSeenDaysAgo', { count: days });
  return t('presence.lastSeenAt', { date: formatDateNumeric(d) });
}

/**
 * Относительная дата события (когда устройство верифицировано):
 * «сегодня» / «N дн. назад» / «N нед. назад» / «19 сент. 2026».
 */
export function formatRelativeEventDate(
  date: DateInput,
  now: Date = new Date(),
): string {
  const d = toDate(date);
  const days = Math.floor((now.getTime() - d.getTime()) / 86_400_000);
  if (days < 1) return t('verified.today');
  if (days < 7) return t('verified.daysAgo', { count: days });
  if (days < 30) return t('verified.weeksAgo', { count: Math.floor(days / 7) });
  return formatDateShort(d, { withYear: true });
}
