import { formatDuration, formatLocalTime } from '@netwatch/shared';
import type { DeviceStatus } from '@netwatch/shared';
import { AMBER, CONTENT_WIDTH, GREEN, INK, MARGIN, MUTED, PdfWriter, RED, RULE } from './pdf';
import type { Cell, Column } from './pdf';
import { DISPLAY_OFFSET_MS, loadReport } from './reports';
import type { SiteRow } from '../types';

const DAY_MS = 86_400_000;
/** The cron sends a missed report only within this long after its time. */
export const REPORT_GRACE_MS = 60 * 60 * 1000;
/** The PDF lists at most this many events (the dashboard export has them all). */
const MAX_PDF_EVENTS = 400;

/** The latest scheduled instant at or before `now` for a local HH:MM (Asia/Phnom_Penh). */
export function lastReportTime(reportTime: string, now: number): number {
  const [h = 8, m = 0] = reportTime.split(':').map(Number);
  const localMidnight = Math.floor((now + DISPLAY_OFFSET_MS) / DAY_MS) * DAY_MS - DISPLAY_OFFSET_MS;
  const today = localMidnight + (h * 60 + m) * 60_000;
  return today <= now ? today : today - DAY_MS;
}

export interface DailyReport {
  pdf: Uint8Array;
  fileName: string;
  caption: string;
}

type ReportSite = Pick<SiteRow, 'id' | 'company_id' | 'name'>;

/** The site's report for the 24 hours ending at `to`. */
export async function buildDailyReport(
  db: D1Database,
  site: ReportSite,
  to: number,
  now = Date.now(),
): Promise<DailyReport> {
  const from = to - DAY_MS;
  const data = await loadReport(
    db,
    site.company_id,
    { site_id: site.id, from, to, format: 'xlsx', sheet: 'events' },
    now,
  );
  const { results: current } = await db
    .prepare('SELECT id, status, enabled FROM devices WHERE site_id = ?')
    .bind(site.id)
    .all<{ id: string; status: DeviceStatus; enabled: number }>();
  const nowState = new Map(current.map((d) => [d.id, d]));

  const measured = data.summary.filter((s) => s.uptime_pct !== null);
  const uptime =
    measured.length > 0
      ? measured.reduce((sum, s) => sum + (s.uptime_pct ?? 0), 0) / measured.length
      : null;
  const outages = data.summary.reduce((n, s) => n + s.down_count, 0);
  const downSec = data.summary.reduce((n, s) => n + s.downtime_sec, 0);
  const downNow = current.filter((d) => d.enabled === 1 && d.status === 'down').length;
  const uptimeText = uptime === null ? '-' : `${uptime.toFixed(2)}%`;
  const period = `${formatLocalTime(from)} - ${formatLocalTime(to)}`;

  const w = await PdfWriter.create(`OnePing daily report - ${site.name}`);

  // Header
  w.label('OnePing  /  daily report', MARGIN, w.y - 8);
  w.text(site.name, MARGIN, w.y - 34, { font: w.bold, size: 20, width: CONTENT_WIDTH });
  w.text(`${period}  (Phnom Penh, UTC+7)`, MARGIN, w.y - 52, { size: 10, color: MUTED });
  w.y -= 72;

  // Key figures
  const boxes: [string, string, typeof INK | undefined][] = [
    ['Site uptime', uptimeText, undefined],
    [
      'Devices',
      `${current.length}${downNow ? `  (${downNow} down now)` : ''}`,
      downNow ? RED : undefined,
    ],
    ['Outages', String(outages), outages ? RED : undefined],
    ['Total downtime', downSec ? formatDuration(downSec) : '0', undefined],
  ];
  const gap = 8;
  const boxW = (CONTENT_WIDTH - gap * 3) / 4;
  boxes.forEach(([label, value, color], i) => {
    const x = MARGIN + i * (boxW + gap);
    w.page.drawRectangle({
      x,
      y: w.y - 46,
      width: boxW,
      height: 46,
      borderColor: RULE,
      borderWidth: 0.8,
    });
    w.label(label, x + 8, w.y - 14);
    w.text(value, x + 8, w.y - 36, {
      font: w.monoBold,
      size: 13,
      color: color ?? INK,
      width: boxW - 16,
    });
  });
  w.y -= 58;

  // Devices
  w.section(`Devices (${data.summary.length})`);
  const deviceCols: Column[] = [
    { title: 'Device', width: 140 },
    { title: 'IP', width: 88, mono: true },
    { title: 'Type', width: 56 },
    { title: 'Now', width: 56 },
    { title: 'Outages', width: 52, align: 'right', mono: true },
    { title: 'Downtime', width: 64, align: 'right', mono: true },
    { title: 'Uptime', width: CONTENT_WIDTH - 456, align: 'right', mono: true },
  ];
  const statusCell = (id: string): Cell => {
    const d = nowState.get(id);
    if (!d) return { text: '-', color: MUTED };
    if (d.enabled !== 1) return { text: 'Disabled', color: MUTED };
    if (d.status === 'up') return { text: 'Up', color: GREEN, bold: true };
    if (d.status === 'down') return { text: 'Down', color: RED, bold: true };
    if (d.status === 'unstable') return { text: 'Unstable', color: AMBER, bold: true };
    return { text: 'Unknown', color: MUTED };
  };
  w.table(
    deviceCols,
    data.summary.map((s) => [
      { text: s.device_name, bold: true },
      { text: s.device_ip },
      { text: s.device_type },
      statusCell(s.device_id),
      { text: String(s.down_count), color: s.down_count ? RED : INK },
      { text: s.downtime_sec ? formatDuration(s.downtime_sec) : '0' },
      { text: s.uptime_pct === null ? '-' : `${s.uptime_pct.toFixed(2)}%`, bold: true },
    ]),
  );
  if (data.summary.length === 0) {
    w.y -= 16;
    w.text('No devices yet.', MARGIN, w.y, { color: MUTED });
  }

  // Events, oldest first
  const events = [...data.events].reverse();
  w.section(`Events (${events.length})`);
  if (events.length === 0) {
    w.y -= 14;
    w.text('No outages or site changes in this period.', MARGIN, w.y, { color: MUTED });
  } else {
    const shown = events.slice(0, MAX_PDF_EVENTS);
    w.table(
      [
        { title: 'Time', width: 96, mono: true },
        { title: 'Device', width: 156 },
        { title: 'IP', width: 94, mono: true },
        { title: 'Event', width: 84, mono: true },
        { title: 'Downtime', width: CONTENT_WIDTH - 430, align: 'right', mono: true },
      ],
      shown.map((e) => {
        const bad = e.event === 'DOWN' || e.event === 'SITE_OFFLINE';
        const warn = e.event === 'UNSTABLE';
        return [
          { text: formatLocalTime(e.occurred_at) },
          {
            text: e.device_id === null ? '(whole site)' : (e.device_name ?? '(deleted device)'),
          },
          { text: e.device_ip ?? '' },
          { text: e.event.replace('_', ' '), color: bad ? RED : warn ? AMBER : GREEN, bold: true },
          { text: e.downtime_sec != null ? formatDuration(e.downtime_sec) : '' },
        ];
      }),
    );
    if (events.length > shown.length) {
      w.y -= 14;
      w.text(
        `${events.length - shown.length} more events are not shown. Export the full list from the dashboard.`,
        MARGIN,
        w.y,
        { size: 8.5, color: MUTED },
      );
    }
  }

  w.footer(`OnePing - generated ${formatLocalTime(now)} (Phnom Penh)`);
  const pdf = await w.save();

  const day = new Date(to + DISPLAY_OFFSET_MS).toISOString().slice(0, 10);
  const downText = downSec ? formatDuration(downSec) : '0';
  const caption = [
    `🏢 ${site.name}`,
    `📊 របាយការណ៍ប្រចាំថ្ងៃ · ${period} · ដំណើរការ ${uptimeText} · ដាច់ ${outages} ដង · សរុប ${downText}`,
    `Daily report · ${period} (Phnom Penh) · uptime ${uptimeText} · ${outages} ${outages === 1 ? 'outage' : 'outages'} · ${downText} down`,
    downNow
      ? `🔴 ឧបករណ៍ ${downNow} កំពុងដាច់ · ${downNow} ${downNow === 1 ? 'device is' : 'devices are'} down now`
      : '🟢 ឧបករណ៍ទាំងអស់ដំណើរការ · All devices up now',
  ].join('\n');
  return { pdf, fileName: `OnePing-${slugify(site.name)}-${day}.pdf`, caption };
}

function slugify(s: string): string {
  return (
    s
      .normalize('NFKD')
      .replace(/[^\w\s-]/g, '')
      .trim()
      .replace(/\s+/g, '-')
      .slice(0, 40) || 'site'
  );
}
