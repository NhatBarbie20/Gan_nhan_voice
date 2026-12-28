export const TIMEZONE_VN = "Asia/Ho_Chi_Minh";

const ISO_HAS_TZ = /(?:Z|[+-]\d{2}:?\d{2})$/i;

const dateTimeFormatter = new Intl.DateTimeFormat("vi-VN", {
  timeZone: TIMEZONE_VN,
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});

const dateFormatter = new Intl.DateTimeFormat("vi-VN", {
  timeZone: TIMEZONE_VN,
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
});

const timeFormatter = new Intl.DateTimeFormat("vi-VN", {
  timeZone: TIMEZONE_VN,
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});

/**
 * Parse a server timestamp safely. Bare ISO timestamps (without Z / offset)
 * are treated as UTC so they never shift by local browser offset unexpectedly.
 */
export function parseServerDate(value?: string | Date | null): Date | null {
  if (!value) return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }
  const raw = value.trim();
  if (!raw) return null;
  const looksIsoWithoutTz = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(raw) && !ISO_HAS_TZ.test(raw);
  const normalized = looksIsoWithoutTz ? `${raw.replace(" ", "T")}Z` : raw;
  const parsed = new Date(normalized);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/** Format timestamp as `DD/MM/YYYY HH:mm:ss` in GMT+7 (`Asia/Ho_Chi_Minh`). */
export function formatDateTimeVN(value?: string | Date | null): string {
  const dt = parseServerDate(value);
  if (!dt) return "—";
  const parts = Object.fromEntries(dateTimeFormatter.formatToParts(dt).map((p) => [p.type, p.value]));
  return `${parts.day}/${parts.month}/${parts.year} ${parts.hour}:${parts.minute}:${parts.second}`;
}

/** Format date as `DD/MM/YYYY` in GMT+7 (`Asia/Ho_Chi_Minh`). */
export function formatDateVN(value?: string | Date | null): string {
  const dt = parseServerDate(value);
  if (!dt) return "—";
  const parts = Object.fromEntries(dateFormatter.formatToParts(dt).map((p) => [p.type, p.value]));
  return `${parts.day}/${parts.month}/${parts.year}`;
}

/** Format time as `HH:mm:ss` in GMT+7 (`Asia/Ho_Chi_Minh`). */
export function formatTimeVN(value?: string | Date | null): string {
  const dt = parseServerDate(value);
  if (!dt) return "—";
  const parts = Object.fromEntries(timeFormatter.formatToParts(dt).map((p) => [p.type, p.value]));
  return `${parts.hour}:${parts.minute}:${parts.second}`;
}

/** Convert an `<input type="date">` value (`YYYY-MM-DD`) to end-of-day GMT+7 ISO string. */
export function endOfDayVNToIso(dateStr: string): string {
  return `${dateStr}T23:59:59+07:00`;
}
