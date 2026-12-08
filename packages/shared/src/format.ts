import { DISPLAY_TIME_ZONE } from './common';

const localFmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: DISPLAY_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** `YYYY-MM-DD HH:mm` in Asia/Phnom_Penh. */
export function formatLocalTime(unixMs: number): string {
  const parts = Object.fromEntries(
    localFmt.formatToParts(new Date(unixMs)).map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
}

/** `2d 3h 4m`, `1h 12m`, `5m`, `42s`. */
export function formatDuration(totalSec: number): string {
  const s = Math.max(0, Math.round(totalSec));
  if (s < 60) return `${s}s`;
  const d = Math.floor(s / 86_400);
  const h = Math.floor((s % 86_400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const out: string[] = [];
  if (d) out.push(`${d}d`);
  if (h) out.push(`${h}h`);
  if (m || out.length === 0) out.push(`${m}m`);
  return out.join(' ');
}

/** Start of a `YYYY-MM-DD` day in Asia/Phnom_Penh (UTC+7, no DST), as unix ms. */
export function localDayStart(day: string): number {
  return Date.parse(`${day}T00:00:00.000+07:00`);
}

/** End (last ms) of a `YYYY-MM-DD` day in Asia/Phnom_Penh, as unix ms. */
export function localDayEnd(day: string): number {
  return Date.parse(`${day}T23:59:59.999+07:00`);
}
