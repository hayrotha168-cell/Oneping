import { Hono } from 'hono';
import { exportQuerySchema } from '@netwatch/shared';
import { toCsv } from '../lib/csv';
import { parseWith } from '../lib/http';
import {
  DISPLAY_OFFSET_MS,
  EVENT_COLUMNS,
  SUMMARY_COLUMNS,
  eventCells,
  loadReport,
  summaryText,
} from '../lib/reports';
import type { ReportData } from '../lib/reports';
import { toXlsx } from '../lib/xlsx';
import type { XlsxSheet } from '../lib/xlsx';
import type { AppEnv } from '../types';

export const reportRoutes = new Hono<AppEnv>();

function localDate(ms: number): string {
  return new Date(ms + DISPLAY_OFFSET_MS).toISOString().slice(0, 10);
}

function fileName(base: string, data: ReportData, ext: string): string {
  const range = `${data.rangeFrom !== null ? localDate(data.rangeFrom) : 'start'}_${localDate(data.rangeTo)}`;
  return `${base}-${range}.${ext}`;
}

function slug(s: string): string {
  return (
    s
      .normalize('NFKD')
      .replace(/[^\w\s-]/g, '')
      .trim()
      .replace(/\s+/g, '-')
      .toLowerCase()
      .slice(0, 40) || 'site'
  );
}

reportRoutes.get('/export', async (c) => {
  const q = parseWith(exportQuerySchema, c.req.query());
  const companyId = c.get('user').company_id;
  const data = await loadReport(c.env.DB, companyId, q, Date.now());

  let base = 'netwatch';
  if (q.site_id) {
    const site = await c.env.DB.prepare('SELECT name FROM sites WHERE id = ? AND company_id = ?')
      .bind(q.site_id, companyId)
      .first<{ name: string }>();
    base += `-${slug(site?.name ?? 'site')}`;
  }

  const headers: Record<string, string> = {
    'cache-control': 'no-store',
    'x-netwatch-event-rows': String(data.events.length),
    'x-netwatch-truncated': String(data.truncated),
  };

  if (q.format === 'csv') {
    const csv =
      q.sheet === 'summary'
        ? toCsv(
            SUMMARY_COLUMNS,
            data.summary.map((s) => {
              const t = summaryText(s);
              return [
                s.site_name,
                s.device_name,
                s.device_ip,
                s.device_type,
                s.down_count,
                t.downtime,
                s.downtime_sec,
                s.uptime_pct,
                t.from,
                t.to,
              ];
            }),
          )
        : toCsv(
            EVENT_COLUMNS,
            data.events.map((e) => {
              const x = eventCells(e);
              return [x.site, x.device, x.ip, x.type, x.event, x.timeText, x.downtime];
            }),
          );
    const name = fileName(`${base}-${q.sheet}`, data, 'csv');
    return c.body(csv, 200, {
      ...headers,
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="${name}"`,
    });
  }

  const sheets: XlsxSheet[] = [
    {
      name: 'Events',
      columns: [
        { header: 'Site', width: 22 },
        { header: 'Device', width: 26 },
        { header: 'IP', width: 16 },
        { header: 'Type', width: 10 },
        { header: 'Event', width: 14 },
        { header: 'Time', width: 18 },
        { header: 'Downtime', width: 12 },
      ],
      rows: data.events.map((e) => {
        const x = eventCells(e);
        return [x.site, x.device, x.ip, x.type, x.event, { date: e.occurred_at }, x.downtime];
      }),
    },
    {
      name: 'Summary',
      columns: [
        { header: 'Site', width: 22 },
        { header: 'Device', width: 26 },
        { header: 'IP', width: 16 },
        { header: 'Type', width: 10 },
        { header: 'Down count', width: 12 },
        { header: 'Total downtime', width: 16 },
        { header: 'Downtime (s)', width: 14 },
        { header: 'Uptime %', width: 11 },
        { header: 'From', width: 18 },
        { header: 'To', width: 18 },
      ],
      rows: data.summary.map((s) => [
        s.site_name,
        s.device_name,
        s.device_ip,
        s.device_type,
        { number: s.down_count, format: 'int' },
        summaryText(s).downtime,
        { number: s.downtime_sec, format: 'int' },
        s.uptime_pct === null ? null : { number: s.uptime_pct, format: 'percent2' },
        { date: s.period_start },
        { date: s.period_end },
      ]),
    },
  ];
  if (data.truncated) {
    sheets[0]?.rows.push([`Truncated: only the newest ${data.events.length} events are included.`]);
  }
  const name = fileName(base, data, 'xlsx');
  return c.body(toXlsx(sheets, DISPLAY_OFFSET_MS), 200, {
    ...headers,
    'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'content-disposition': `attachment; filename="${name}"`,
  });
});
