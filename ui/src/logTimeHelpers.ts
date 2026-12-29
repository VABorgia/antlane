import type { Locale } from "./types";

export interface FormattedLogTimestamp {
  text: string;
  isNonToday: boolean;
  fullTitle: string;
}

const fullDateTimeFormatterCache = new Map<string, Intl.DateTimeFormat>();

function getFullDateTimeFormatter(locale: Locale): Intl.DateTimeFormat {
  let formatter = fullDateTimeFormatterCache.get(locale);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
      timeZone: "UTC",
    });
    fullDateTimeFormatterCache.set(locale, formatter);
  }
  return formatter;
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/**
 * Returns true if `timestampMs` falls on the same local calendar day as `referenceDate`.
 */
export function isSameLocalCalendarDay(
  timestampMs: number,
  referenceDate: Date = new Date(),
): boolean {
  const date = new Date(timestampMs);
  return (
    date.getFullYear() === referenceDate.getFullYear() &&
    date.getMonth() === referenceDate.getMonth() &&
    date.getDate() === referenceDate.getDate()
  );
}

/**
 * Formats a log row timestamp on a single line:
 * - Same local calendar day: `HH:MM:SS`
 * - Non-today: `MM-DD HH:MM:SS` (year omitted per compact log design)
 * Hover `fullTitle` always includes the full date with year.
 */
export function formatLogRowTimestamp(
  timestampMs: number | null | undefined,
  locale: Locale,
  referenceDate: Date = new Date(),
): FormattedLogTimestamp {
  if (
    timestampMs === null ||
    timestampMs === undefined ||
    !Number.isFinite(timestampMs)
  ) {
    return { text: "", isNonToday: false, fullTitle: "" };
  }

  const date = new Date(timestampMs);
  if (Number.isNaN(date.getTime())) {
    return { text: "", isNonToday: false, fullTitle: "" };
  }

  const timePart = `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
  const isNonToday = !isSameLocalCalendarDay(timestampMs, referenceDate);
  const text = isNonToday
    ? `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${timePart}`
    : timePart;

  const localWallClockUtc = new Date(
    Date.UTC(
      date.getFullYear(),
      date.getMonth(),
      date.getDate(),
      date.getHours(),
      date.getMinutes(),
      date.getSeconds(),
    ),
  );
  const fullTitle = getFullDateTimeFormatter(locale).format(localWallClockUtc);

  return { text, isNonToday, fullTitle };
}

/**
 * Returns true if any valid timestamp in `timestamps` falls on a different local calendar day
 * than `referenceDate`.
 */
export function hasNonTodayTimestamps(
  timestamps: Iterable<number | null | undefined>,
  referenceDate: Date = new Date(),
): boolean {
  for (const ts of timestamps) {
    if (ts !== null && ts !== undefined && Number.isFinite(ts)) {
      if (!isSameLocalCalendarDay(ts, referenceDate)) {
        return true;
      }
    }
  }
  return false;
}
