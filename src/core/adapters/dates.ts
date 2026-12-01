function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function isValidCalendarDateTime(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
): boolean {
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    !Number.isInteger(hour) ||
    !Number.isInteger(minute) ||
    !Number.isInteger(second)
  ) {
    return false;
  }
  if (year < 1900 || year > 2999) return false;
  if (month < 1 || month > 12) return false;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) {
    return false;
  }
  const probe = new Date(Date.UTC(year, month - 1, day));
  return (
    probe.getUTCFullYear() === year &&
    probe.getUTCMonth() === month - 1 &&
    probe.getUTCDate() === day
  );
}

function formatIsoDateTime(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
): string | null {
  if (!isValidCalendarDateTime(year, month, day, hour, minute, second)) {
    return null;
  }
  return `${year}-${pad2(month)}-${pad2(day)}T${pad2(hour)}:${pad2(minute)}:${pad2(second)}`;
}

function formatExcelDateUtc(date: Date): string | null {
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  return formatIsoDateTime(
    date.getUTCFullYear(),
    date.getUTCMonth() + 1,
    date.getUTCDate(),
    date.getUTCHours(),
    date.getUTCMinutes(),
    date.getUTCSeconds(),
  );
}

/**
 * Parses Shopee timestamps in `YYYY-MM-DD HH:mm` or `YYYY-MM-DD HH:mm:ss`
 * (or ISO `YYYY-MM-DDTHH:mm(:ss)` / Excel `Date`) into `YYYY-MM-DDTHH:mm:ss`.
 */
export function parseShopeeDate(raw: unknown): string | null {
  if (raw == null) return null;
  if (raw instanceof Date) {
    return formatExcelDateUtc(raw);
  }
  if (typeof raw !== 'string') return null;

  const trimmed = raw.trim();
  if (!trimmed) return null;

  const match =
    /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(trimmed);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = match[4] !== undefined ? Number(match[4]) : 0;
  const minute = match[5] !== undefined ? Number(match[5]) : 0;
  const second = match[6] !== undefined ? Number(match[6]) : 0;

  return formatIsoDateTime(year, month, day, hour, minute, second);
}

/**
 * Parses TikTok timestamps explicitly in `DD/MM/YYYY HH:mm:ss` or `DD/MM/YYYY HH:mm`
 * (day-first format, never delegated to `new Date(str)`), plus Excel `Date` objects.
 */
export function parseTikTokDate(raw: unknown): string | null {
  if (raw == null) return null;
  if (raw instanceof Date) {
    return formatExcelDateUtc(raw);
  }
  if (typeof raw !== 'string') return null;

  const trimmed = raw.trim();
  if (!trimmed) return null;

  const match =
    /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(trimmed);
  if (!match) return null;

  const day = Number(match[1]);
  const month = Number(match[2]);
  const year = Number(match[3]);
  const hour = match[4] !== undefined ? Number(match[4]) : 0;
  const minute = match[5] !== undefined ? Number(match[5]) : 0;
  const second = match[6] !== undefined ? Number(match[6]) : 0;

  return formatIsoDateTime(year, month, day, hour, minute, second);
}
