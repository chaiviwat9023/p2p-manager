/**
 * Formats a numeric value in THB currency with tabular-friendly two-decimal precision when needed.
 */
export function formatThb(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return '—';
  }
  const hasDecimals = Math.abs(value % 1) > 0.0001;
  return `฿${value.toLocaleString('en-US', {
    minimumFractionDigits: hasDecimals ? 2 : 0,
    maximumFractionDigits: 2,
  })}`;
}

/**
 * Formats an integer/unit count with thousands separators.
 */
export function formatUnits(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return '—';
  }
  return value.toLocaleString('en-US');
}

/**
 * Formats an ISO-8601 / SQLite timestamp (`YYYY-MM-DDTHH:mm:ss` or `YYYY-MM-DD HH:mm:ss`)
 * into a compact readable string `YYYY-MM-DD HH:mm`.
 */
export function formatDateTime(value: string | null | undefined): string {
  if (!value) return '—';
  const trimmed = value.trim();
  const match = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::(\d{2}))?/.exec(trimmed);
  if (match) {
    return `${match[1]} ${match[2]}`;
  }
  return trimmed;
}

/**
 * Returns the current local wall-clock timestamp formatted for `<input type="datetime-local">`
 * (`YYYY-MM-DDTHH:mm`).
 */
export function currentDatetimeLocal(): string {
  const now = new Date();
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  const hh = String(now.getHours()).padStart(2, '0');
  const min = String(now.getMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}T${hh}:${min}`;
}

/**
 * Normalizes a `<input type="datetime-local">` value (`YYYY-MM-DDTHH:mm` or `YYYY-MM-DDTHH:mm:ss`)
 * to `YYYY-MM-DDTHH:mm:ss` to match SQLite lexicographical timestamp ordering in `v_current_stock`.
 */
export function normalizeDatetimeLocalToIso(value: string): string {
  const trimmed = value.trim();
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(trimmed)) {
    return `${trimmed}:00`;
  }
  return trimmed;
}

/**
 * Extracts a concise user-facing message from an unknown thrown error.
 */
export function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  try {
    return JSON.stringify(error);
  } catch {
    return 'เกิดข้อผิดพลาดที่ไม่ทราบสาเหตุ';
  }
}
