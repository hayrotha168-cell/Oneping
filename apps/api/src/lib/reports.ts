import { MAX_EXPORT_ROWS, formatDuration, formatLocalTime } from '@netwatch/shared';
import type { DeviceType, EventType, ExportQuery } from '@netwatch/shared';

/** Asia/Phnom_Penh is UTC+7 all year (no DST). */
export const DISPLAY_OFFSET_MS = 7 * 3600 * 1000;

export interface ReportEvent {
  id: string;
  site_id: string;
  site_name: string | null;
  device_id: string | null;
  device_name: string | null;
  device_ip: string | null;
  device_type: DeviceType | null;
  event: EventType;
  latency_ms: number | null;
  downtime_sec: number | null;
  occurred_at: number;
}

export interface SummaryRow {
  site_name: string;
  device_id: string;
  device_name: string;
  device_ip: string;
  device_type: DeviceType;
  down_count: number;
  downtime_sec: number;
  /** null when the measured period is empty. */
  uptime_pct: number | null;
  period_start: number;
  period_end: number;
}

export interface ReportData {
  events: ReportEvent[];
  truncated: boolean;
  summary: SummaryRow[];
  rangeFrom: number | null;
  rangeTo: number;
}

interface DeviceInfo {
  id: string;
  site_name: string;
  name: string;
  ip: string;
  type: DeviceType;
  created_at: number;
}

interface Transition {
  device_id: string;
  event: 'DOWN' | 'UP';
  downtime_sec: number | null;
  occurred_at: number;
}

/** WHERE parts for the report filters, always limited to the caller's company. */
function filterSql(
  q: Pick<ExportQuery, 'site_id' | 'device_id'>,
  alias: string,
  companyId: string,
) {
  const where: string[] = [`${alias}.site_id IN (SELECT id FROM sites WHERE company_id = ?)`];
  const params: string[] = [companyId];
  if (q.site_id) {
    where.push(`${alias}.site_id = ?`);
    params.push(q.site_id);
  }
  if (q.device_id) {
    where.push(`${alias}.${alias === 'd' ? 'id' : 'device_id'} = ?`);
    params.push(q.device_id);
  }
  return { where, params };
}

/**
 * Downtime of one device inside [start, end], from its DOWN/UP transitions in time order.
 * `prior` is its last transition before `start` (tells us if it was already down).
 * An UP without a matching DOWN (DOWN older than the data) uses its `downtime_sec`.
 */
export function downtimeWithin(
  transitions: Transition[],
  prior: Transition | undefined,
  start: number,
  end: number,
): number {
  let downSince: number | null = prior?.event === 'DOWN' ? prior.occurred_at : null;
  let totalMs = 0;
  const add = (a: number, b: number) => {
    const lo = Math.max(a, start);
    const hi = Math.min(b, end);
    if (hi > lo) totalMs += hi - lo;
  };
  for (const t of transitions) {
    if (t.event === 'DOWN') {
      downSince ??= t.occurred_at;
    } else if (downSince !== null) {
      add(downSince, t.occurred_at);
      downSince = null;
    } else if (t.downtime_sec != null) {
      add(t.occurred_at - t.downtime_sec * 1000, t.occurred_at);
    }
  }
  if (downSince !== null) add(downSince, end);
  return Math.round(totalMs / 1000);
}

export async function loadReport(
  db: D1Database,
  companyId: string,
  q: ExportQuery,
  now: number,
): Promise<ReportData> {
  const rangeTo = Math.min(q.to ?? now, now);
  const rangeFrom = q.from ?? null;

  // ---- Events sheet: same filters as GET /api/admin/events ----
  const ev = filterSql(q, 'e', companyId);
  if (q.event) {
    ev.where.push('e.event = ?');
    ev.params.push(q.event);
  }
  const evWhere = [...ev.where];
  const evParams: (string | number)[] = [...ev.params];
  if (q.from !== undefined) {
    evWhere.push('e.occurred_at >= ?');
    evParams.push(q.from);
  }
  if (q.to !== undefined) {
    evWhere.push('e.occurred_at <= ?');
    evParams.push(q.to);
  }
  const { results: eventRows } = await db
    .prepare(
      `SELECT e.id, e.site_id, s.name AS site_name, e.device_id, d.name AS device_name,
              d.ip AS device_ip, d.type AS device_type, e.event, e.latency_ms, e.downtime_sec,
              e.occurred_at
         FROM events e
         LEFT JOIN sites s ON s.id = e.site_id
         LEFT JOIN devices d ON d.id = e.device_id
         WHERE ${evWhere.join(' AND ')}
        ORDER BY e.occurred_at DESC, e.id
        LIMIT ?`,
    )
    .bind(...evParams, MAX_EXPORT_ROWS + 1)
    .all<ReportEvent>();
  const truncated = eventRows.length > MAX_EXPORT_ROWS;
  if (truncated) eventRows.length = MAX_EXPORT_ROWS;

  // ---- Summary: current devices in scope ----
  const dv = filterSql(q, 'd', companyId);
  const { results: devices } = await db
    .prepare(
      `SELECT d.id, s.name AS site_name, d.name, d.ip, d.type, d.created_at
         FROM devices d JOIN sites s ON s.id = d.site_id
         WHERE ${dv.where.join(' AND ')}
        ORDER BY s.name, d.name`,
    )
    .bind(...dv.params)
    .all<DeviceInfo>();

  const tr = filterSql(q, 'e', companyId);
  const trWhere = [...tr.where, "e.event IN ('DOWN', 'UP')", 'e.device_id IS NOT NULL'];
  const [inRange, prior] = await db.batch([
    db
      .prepare(
        `SELECT e.device_id, e.event, e.downtime_sec, e.occurred_at FROM events e
          WHERE ${[...trWhere, 'e.occurred_at >= ?', 'e.occurred_at <= ?'].join(' AND ')}
          ORDER BY e.occurred_at, e.rowid`,
      )
      .bind(...tr.params, rangeFrom ?? 0, rangeTo),
    db
      .prepare(
        `SELECT e.device_id, e.event, e.downtime_sec, MAX(e.occurred_at) AS occurred_at
           FROM events e
          WHERE ${[...trWhere, 'e.occurred_at < ?'].join(' AND ')}
          GROUP BY e.device_id`,
      )
      .bind(...tr.params, rangeFrom ?? 0),
  ]);

  const byDevice = new Map<string, Transition[]>();
  for (const t of (inRange?.results ?? []) as Transition[]) {
    const list = byDevice.get(t.device_id) ?? [];
    list.push(t);
    byDevice.set(t.device_id, list);
  }
  const priorByDevice = new Map(
    ((prior?.results ?? []) as Transition[]).map((t) => [t.device_id, t]),
  );

  const summary: SummaryRow[] = devices.map((d) => {
    const transitions = byDevice.get(d.id) ?? [];
    const start = Math.max(rangeFrom ?? d.created_at, d.created_at);
    const end = rangeTo;
    const downtime =
      end > start ? downtimeWithin(transitions, priorByDevice.get(d.id), start, end) : 0;
    const periodSec = (end - start) / 1000;
    const uptime =
      periodSec > 0 ? Math.max(0, Math.min(100, 100 * (1 - downtime / periodSec))) : null;
    return {
      site_name: d.site_name,
      device_id: d.id,
      device_name: d.name,
      device_ip: d.ip,
      device_type: d.type,
      down_count: transitions.filter((t) => t.event === 'DOWN' && t.occurred_at >= start).length,
      downtime_sec: downtime,
      uptime_pct: uptime === null ? null : Math.round(uptime * 100) / 100,
      period_start: start,
      period_end: end,
    };
  });

  return { events: eventRows, truncated, summary, rangeFrom, rangeTo };
}

export const EVENT_COLUMNS = ['Site', 'Device', 'IP', 'Type', 'Event', 'Time', 'Downtime'];
export const SUMMARY_COLUMNS = [
  'Site',
  'Device',
  'IP',
  'Type',
  'Down count',
  'Total downtime',
  'Downtime (s)',
  'Uptime %',
  'From',
  'To',
];

export function eventCells(e: ReportEvent) {
  return {
    site: e.site_name ?? '(deleted site)',
    device: e.device_id === null ? '(site)' : (e.device_name ?? '(deleted device)'),
    ip: e.device_ip ?? '',
    type: e.device_type ?? '',
    event: e.event,
    timeText: formatLocalTime(e.occurred_at),
    downtime: e.downtime_sec != null ? formatDuration(e.downtime_sec) : '',
  };
}

export function summaryText(s: SummaryRow) {
  return {
    downtime: formatDuration(s.downtime_sec),
    from: formatLocalTime(s.period_start),
    to: formatLocalTime(s.period_end),
  };
}
