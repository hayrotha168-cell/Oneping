import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import {
  SCAN_PICKUP_MS,
  SCAN_RUN_MS,
  agentScanReportSchema,
  guessDeviceType,
  startScanRequestSchema,
} from '@netwatch/shared';
import type { AgentScanRequest, Scan, ScanHost, ScanStatus } from '@netwatch/shared';
import { notFound, readJson } from '../lib/http';
import type { AppEnv } from '../types';

/** Scans kept per site; older ones are removed when a new one starts. */
const KEEP_SCANS = 5;

interface ScanRow {
  id: string;
  site_id: string;
  range: string | null;
  network: string | null;
  status: ScanStatus;
  hosts: string | null;
  error: string | null;
  requested_at: number;
  started_at: number | null;
  finished_at: number | null;
}

const PICKUP_ERROR =
  'The agent did not start the scan within 3 minutes. Check that it is online and on version 0.1.5 or newer.';
const RUN_ERROR = 'The scan did not finish. Try again.';

/** Marks a scan that waited or ran too long as failed, so a new one can start. */
async function expireStale(db: D1Database, siteId: string, now: number) {
  await db.batch([
    db
      .prepare(
        `UPDATE scans SET status = 'failed', error = ?, finished_at = ?
          WHERE site_id = ? AND status = 'pending' AND requested_at < ?`,
      )
      .bind(PICKUP_ERROR, now, siteId, now - SCAN_PICKUP_MS),
    db
      .prepare(
        `UPDATE scans SET status = 'failed', error = ?, finished_at = ?
          WHERE site_id = ? AND status = 'running' AND started_at < ?`,
      )
      .bind(RUN_ERROR, now, siteId, now - SCAN_RUN_MS),
  ]);
}

async function siteOf(db: D1Database, companyId: string, id: string): Promise<string> {
  const row = await db
    .prepare('SELECT id FROM sites WHERE id = ? AND company_id = ?')
    .bind(id, companyId)
    .first<{ id: string }>();
  if (!row) return notFound('Site');
  return row.id;
}

async function toScan(db: D1Database, row: ScanRow): Promise<Scan> {
  const hosts: ScanHost[] = row.hosts ? (JSON.parse(row.hosts) as ScanHost[]) : [];
  const { results: devices } = await db
    .prepare('SELECT id, ip FROM devices WHERE site_id = ?')
    .bind(row.site_id)
    .all<{ id: string; ip: string }>();
  const byIp = new Map(devices.map((d) => [d.ip, d.id]));
  return {
    id: row.id,
    status: row.status,
    range: row.range,
    network: row.network,
    requested_at: row.requested_at,
    started_at: row.started_at,
    finished_at: row.finished_at,
    error: row.error,
    hosts: hosts.map((h) => ({
      ...h,
      type_guess: guessDeviceType(h),
      device_id: byIp.get(h.ip) ?? null,
    })),
  };
}

// ---------- Dashboard (mounted under /api/admin) ----------

export const scanRoutes = new Hono<AppEnv>();

scanRoutes.post('/sites/:id/scans', async (c) => {
  const db = c.env.DB;
  const user = c.get('user');
  const siteId = await siteOf(db, user.company_id, c.req.param('id'));
  const body = await readJson(c, startScanRequestSchema);
  const now = Date.now();
  await expireStale(db, siteId, now);
  const busy = await db
    .prepare(`SELECT id FROM scans WHERE site_id = ? AND status IN ('pending', 'running')`)
    .bind(siteId)
    .first();
  if (busy) throw new HTTPException(409, { message: 'A scan is already running for this site' });

  const id = crypto.randomUUID();
  await db.batch([
    db
      .prepare(
        `INSERT INTO scans (id, site_id, range, status, requested_by, requested_at)
         VALUES (?, ?, ?, 'pending', ?, ?)`,
      )
      .bind(id, siteId, body.range?.trim() || null, user.id, now),
    db
      .prepare(
        `DELETE FROM scans WHERE site_id = ? AND id NOT IN
           (SELECT id FROM scans WHERE site_id = ? ORDER BY requested_at DESC LIMIT ?)`,
      )
      .bind(siteId, siteId, KEEP_SCANS),
  ]);
  const row = await db.prepare('SELECT * FROM scans WHERE id = ?').bind(id).first<ScanRow>();
  if (!row) return notFound('Scan');
  return c.json(await toScan(db, row), 201);
});

scanRoutes.get('/sites/:id/scans/latest', async (c) => {
  const db = c.env.DB;
  const siteId = await siteOf(db, c.get('user').company_id, c.req.param('id'));
  await expireStale(db, siteId, Date.now());
  const row = await db
    .prepare('SELECT * FROM scans WHERE site_id = ? ORDER BY requested_at DESC LIMIT 1')
    .bind(siteId)
    .first<ScanRow>();
  if (!row) return c.body(null, 204);
  return c.json(await toScan(db, row));
});

// ---------- Agent (mounted under /api/agent, behind agentAuth) ----------

/** The scan the agent should run now, for the heartbeat response. */
export async function pendingScanFor(
  db: D1Database,
  siteId: string,
): Promise<AgentScanRequest | null> {
  return db
    .prepare(
      `SELECT id, range FROM scans WHERE site_id = ? AND status = 'pending' AND requested_at >= ?
        ORDER BY requested_at LIMIT 1`,
    )
    .bind(siteId, Date.now() - SCAN_PICKUP_MS)
    .first<AgentScanRequest>();
}

export const agentScanRoutes = new Hono<AppEnv>();

agentScanRoutes.post('/:id', async (c) => {
  const db = c.env.DB;
  const { site_id } = c.get('agent');
  const report = await readJson(c, agentScanReportSchema);
  const id = c.req.param('id');
  const now = Date.now();
  const stmt =
    report.status === 'running'
      ? db
          .prepare(
            `UPDATE scans SET status = 'running', network = ?, started_at = ?
              WHERE id = ? AND site_id = ? AND status = 'pending'`,
          )
          .bind(report.network, now, id, site_id)
      : report.status === 'done'
        ? db
            .prepare(
              `UPDATE scans SET status = 'done', network = ?, hosts = ?, finished_at = ?,
                      started_at = COALESCE(started_at, ?)
                WHERE id = ? AND site_id = ? AND status IN ('pending', 'running')`,
            )
            .bind(report.network, JSON.stringify(report.hosts), now, now, id, site_id)
        : db
            .prepare(
              `UPDATE scans SET status = 'failed', error = ?, finished_at = ?
                WHERE id = ? AND site_id = ? AND status IN ('pending', 'running')`,
            )
            .bind(report.error, now, id, site_id);
  const res = await stmt.run();
  // 409 tells the agent to stop: the scan was expired, finished or is not this site's.
  if (res.meta.changes === 0) throw new HTTPException(409, { message: 'Scan is not open' });
  return c.json({ ok: true });
});
