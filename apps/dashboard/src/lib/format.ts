import { DISPLAY_TIME_ZONE, formatDuration, formatLocalTime } from '@netwatch/shared';

import { t } from './i18n';

export { formatDuration, formatLocalTime };

const dayFmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: DISPLAY_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** Today's date (`YYYY-MM-DD`) in Asia/Phnom_Penh, offset by `days`. */
export function localDay(days = 0): string {
  return dayFmt.format(new Date(Date.now() + days * 86_400_000));
}

export function timeAgo(unixMs: number | null, now = Date.now()): string {
  if (unixMs == null) return t('never');
  const s = Math.max(0, Math.round((now - unixMs) / 1000));
  if (s < 10) return t('just now');
  if (s < 60) return t('{s}s ago', { s });
  return t('{d} ago', { d: formatDuration(s) });
}
