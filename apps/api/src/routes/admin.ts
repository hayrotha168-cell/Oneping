import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import {
  RESTART_MIN_AGENT_VERSION,
  compareVersions,
  createDeviceRequestSchema,
  createSiteRequestSchema,
  eventsQuerySchema,
  updateDeviceRequestSchema,
  updateSiteRequestSchema,
  deleteDevicesRequestSchema,
} from '@netwatch/shared';
import type {
  AgentDisconnectResponse,
  DeleteDevicesResponse,
  Device,
  EventRow,
  EventsResponse,
  OverviewResponse,
  OverviewSite,
  Site,
} from '@netwatch/shared';
import { userAuth } from '../lib/auth';
import { restartWaiting } from '../lib/restart';
import { generateInstallKey } from '../lib/crypto';
import { isUniqueViolation, notFound, parseWith, readJson } from '../lib/http';
import { sendSiteAlert, testMessage } from '../lib/telegram';
import { companyRoutes } from './company';
import { reportRoutes } from './reports';
import { updateRoutes } from './updates';
import { logoRoutes } from './logos';
import { dailyReportRoutes } from './dailyReport';
import { deviceSettingsRoutes } from './deviceSettings';
import { telegramLinkRoutes } from './telegramLink';
import { pairingRoutes } from './pairing';
import { scanRoutes } from './scans';
import { canonicalType } from '../lib/companySeed';
import type { AppEnv, DeviceRow, SiteRow } from '../types';

export const adminRoutes = new Hono<AppEnv>();

adminRoutes.use('*', userAuth);

adminRoutes.route('/reports', reportRoutes);
adminRoutes.route('/', companyRoutes);
adminRoutes.route('/', updateRoutes);
adminRoutes.route('/', logoRoutes);
adminRoutes.route('/', dailyReportRoutes);
adminRoutes.route('/', deviceSettingsRoutes);
adminRoutes.route('/', telegramLinkRoutes);
adminRoutes.route('/', scanRoutes);
adminRoutes.route('/', pairingRoutes);

// ---------- Sites ----------

const toSite = (r: SiteRow): Site => ({
  ...r,
  offline_alert: r.offline_alert === 1,
  agent_restart_at: restartWaiting(r.agent_restart_at, Date.now()) ? r.agent_restart_at : null,
});
const toDevice = (r: DeviceRow): Device => ({ ...r, enabled: r.enabled === 1 });

/** A site of the caller's company; any other site is reported as not found. */
async function getSite(db: D1Database, companyId: string, id: string): Promise<SiteRow> {
  const site = await db
    .prepare('SELECT * FROM sites WHERE id = ? AND company_id = ?')
    .bind(id, companyId)
    .first<SiteRow>();
  return site ?? notFound('Site');
}

adminRoutes.get('/sites', async (c) => {
  const { results } = await c.env.DB.prepare(
    'SELECT * FROM sites WHERE company_id = ? ORDER BY name',
  )
    .bind(c.get('user').company_id)
    .all<SiteRow>();
  return c.json(results.map(toSite));
});

adminRoutes.post('/sites', async (c) => {
  const body = await readJson(c, createSiteRequestSchema);
  const id = crypto.randomUUID();
  await c.env.DB.prepare(
    `INSERT INTO sites (id, company_id, name, install_key, telegram_chat_id, telegram_report_chat_id,
                        report_time, ping_interval_sec, ping_timeout_ms, fail_threshold,
                        latitude, longitude, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      c.get('user').company_id,
      body.name,
      generateInstallKey(),
      body.telegram_chat_id ?? null,
      body.telegram_report_chat_id ?? null,
      body.report_time ?? '08:00',
      body.ping_interval_sec ?? 30,
      body.ping_timeout_ms ?? 1000,
      body.fail_threshold ?? 3,
      body.latitude ?? null,
      body.longitude ?? null,
      Date.now(),
    )
    .run();
  if (body.add_default_devices !== false) {
    await c.env.DB.prepare(
      `INSERT OR IGNORE INTO devices (id, site_id, name, ip, type, enabled, created_at)
       SELECT lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' ||
              substr(lower(hex(randomblob(2))), 2) || '-8' ||
              substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6))),
              ?1, name, ip, type, 1, ?2
         FROM default_devices WHERE company_id = ?3 ORDER BY position`,
    )
      .bind(id, Date.now(), c.get('user').company_id)
      .run();
  }
  return c.json(toSite(await getSite(c.env.DB, c.get('user').company_id, id)), 201);
});

adminRoutes.get('/sites/:id', async (c) =>
  c.json(toSite(await getSite(c.env.DB, c.get('user').company_id, c.req.param('id')))),
);

const SITE_FIELDS = [
  'name',
  'telegram_chat_id',
  'telegram_report_chat_id',
  'report_time',
  'ping_interval_sec',
  'ping_timeout_ms',
  'fail_threshold',
  'unstable_window',
  'unstable_fails',
  'offline_alert',
  'auto_restart_time',
  'auto_shutdown_time',
  'latitude',
  'longitude',
] as const;

adminRoutes.patch('/sites/:id', async (c) => {
  const id = c.req.param('id');
  const body = await readJson(c, updateSiteRequestSchema);
  const fields = SITE_FIELDS.filter((f) => body[f] !== undefined);
  // A chat set by ID has no known group name or topic.
  const titleReset =
    (body.telegram_chat_id !== undefined
      ? ' telegram_chat_title = NULL, telegram_thread_id = NULL,'
      : '') +
    (body.telegram_report_chat_id !== undefined
      ? ' telegram_report_chat_title = NULL, telegram_report_thread_id = NULL,'
      : '');
  // A time that already passed today starts tomorrow instead of acting now.
  const scheduleReset =
    (body.auto_restart_time !== undefined ? ` last_auto_restart_at = ${Date.now()},` : '') +
    (body.auto_shutdown_time !== undefined ? ` last_auto_shutdown_at = ${Date.now()},` : '');
  const res = await c.env.DB.prepare(
    `UPDATE sites SET ${fields.map((f) => `${f} = ?`).join(', ')},${titleReset}${scheduleReset}
            config_version = config_version + 1
      WHERE id = ? AND company_id = ?`,
  )
    .bind(
      ...fields.map((f) => {
        const v = body[f];
        return typeof v === 'boolean' ? Number(v) : (v ?? null);
      }),
      id,
      c.get('user').company_id,
    )
    .run();
  if (res.meta.changes === 0) notFound('Site');
  return c.json(toSite(await getSite(c.env.DB, c.get('user').company_id, id)));
});

adminRoutes.delete('/sites/:id', async (c) => {
  const db = c.env.DB;
  const site = await getSite(db, c.get('user').company_id, c.req.param('id'));
  // Events have no foreign key (they outlive devices), so remove them with the site.
  await db.batch([
    db.prepare('DELETE FROM events WHERE site_id = ?').bind(site.id),
    db.prepare('DELETE FROM sites WHERE id = ?').bind(site.id),
  ]);
  return c.body(null, 204);
});

/**
 * Disconnects the site's agent: its token stops working (agents 0.1.8+ then clear their data and
 * show the connect form). The site goes back to "awaiting agent", so no offline alert is sent.
 */
adminRoutes.post('/sites/:id/agent/disconnect', async (c) => {
  const db = c.env.DB;
  const site = await getSite(db, c.get('user').company_id, c.req.param('id'));
  const [res] = await db.batch([
    db.prepare('UPDATE agents SET revoked = 1 WHERE site_id = ? AND revoked = 0').bind(site.id),
    db
      .prepare(
        `UPDATE sites SET site_status = 'unknown', last_heartbeat_at = NULL,
           agent_update_to = NULL, agent_update_force = 0, agent_updating_until = NULL,
           agent_restart_at = NULL, agent_shutdown_at = NULL
          WHERE id = ?`,
      )
      .bind(site.id),
    db
      .prepare("UPDATE devices SET status = 'unknown', latency_ms = NULL WHERE site_id = ?")
      .bind(site.id),
  ]);
  return c.json<AgentDisconnectResponse>({ disconnected: res?.meta.changes ?? 0 });
});

/** Asks the site's agent to restart; it hears about it in its next heartbeat (within a minute). */
adminRoutes.post('/sites/:id/agent/restart', async (c) => {
  const db = c.env.DB;
  const site = await getSite(db, c.get('user').company_id, c.req.param('id'));
  const agent = await db
    .prepare(
      `SELECT version FROM agents WHERE site_id = ? AND revoked = 0
        ORDER BY created_at DESC LIMIT 1`,
    )
    .bind(site.id)
    .first<{ version: string | null }>();
  if (!agent?.version || site.site_status !== 'online') {
    throw new HTTPException(409, { message: 'The agent is not online' });
  }
  if (compareVersions(agent.version, RESTART_MIN_AGENT_VERSION) < 0) {
    throw new HTTPException(409, {
      message: `Restart needs agent ${RESTART_MIN_AGENT_VERSION} or newer`,
    });
  }
  await db
    .prepare('UPDATE sites SET agent_restart_at = ? WHERE id = ?')
    .bind(Date.now(), site.id)
    .run();
  return c.json(toSite(await getSite(db, c.get('user').company_id, site.id)), 202);
});

adminRoutes.post('/sites/:id/rotate-key', async (c) => {
  const id = c.req.param('id');
  const res = await c.env.DB.prepare(
    'UPDATE sites SET install_key = ? WHERE id = ? AND company_id = ?',
  )
    .bind(generateInstallKey(), id, c.get('user').company_id)
    .run();
  if (res.meta.changes === 0) notFound('Site');
  return c.json(toSite(await getSite(c.env.DB, c.get('user').company_id, id)));
});

adminRoutes.post('/sites/:id/telegram-test', async (c) => {
  const site = await getSite(c.env.DB, c.get('user').company_id, c.req.param('id'));
  if (!site.telegram_chat_id) {
    throw new HTTPException(400, { message: 'Site has no Telegram chat ID' });
  }
  if (!c.env.TELEGRAM_BOT_TOKEN) {
    throw new HTTPException(503, { message: 'TELEGRAM_BOT_TOKEN is not configured' });
  }
  const result = await sendSiteAlert(c.env, site, testMessage(site.name));
  if (!result.ok) throw new HTTPException(502, { message: `Telegram error: ${result.error}` });
  return c.json({ ok: true });
});

// ---------- Devices (every change bumps the site's config_version in the same batch) ----------

const bumpVersion = (db: D1Database, siteId: string) =>
  db.prepare('UPDATE sites SET config_version = config_version + 1 WHERE id = ?').bind(siteId);

adminRoutes.get('/sites/:id/devices', async (c) => {
  const site = await getSite(c.env.DB, c.get('user').company_id, c.req.param('id'));
  const { results } = await c.env.DB.prepare(
    'SELECT * FROM devices WHERE site_id = ? ORDER BY name',
  )
    .bind(site.id)
    .all<DeviceRow>();
  return c.json(results.map(toDevice));
});

adminRoutes.post('/sites/:id/devices', async (c) => {
  const db = c.env.DB;
  const site = await getSite(db, c.get('user').company_id, c.req.param('id'));
  const body = await readJson(c, createDeviceRequestSchema);
  body.type = await requireType(db, site.company_id, body.type);
  const id = crypto.randomUUID();
  try {
    await db.batch([
      db
        .prepare(
          `INSERT INTO devices (id, site_id, name, ip, type, enabled, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          id,
          site.id,
          body.name,
          body.ip,
          body.type,
          body.enabled === false ? 0 : 1,
          Date.now(),
        ),
      bumpVersion(db, site.id),
    ]);
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw new HTTPException(409, {
        message: 'A device with this IP already exists at this site',
      });
    }
    throw err;
  }
  const row = await db.prepare('SELECT * FROM devices WHERE id = ?').bind(id).first<DeviceRow>();
  return c.json(toDevice(row ?? notFound('Device')), 201);
});

const DEVICE_FIELDS = ['name', 'ip', 'type', 'enabled'] as const;

/** The company's spelling of a device type; 400 when it has no such type. */
async function requireType(db: D1Database, companyId: string, type: string): Promise<string> {
  const name = await canonicalType(db, companyId, type);
  if (!name) throw new HTTPException(400, { message: `Unknown device type "${type}"` });
  return name;
}

adminRoutes.patch('/sites/:id/devices/:deviceId', async (c) => {
  const db = c.env.DB;
  const { id: siteId, deviceId } = c.req.param();
  const site = await getSite(db, c.get('user').company_id, siteId);
  const body = await readJson(c, updateDeviceRequestSchema);
  if (body.type !== undefined) body.type = await requireType(db, site.company_id, body.type);
  const fields = DEVICE_FIELDS.filter((f) => body[f] !== undefined);
  const values = fields.map((f) => (f === 'enabled' ? (body.enabled ? 1 : 0) : (body[f] ?? null)));
  let changes: number;
  try {
    const [res] = await db.batch([
      db
        .prepare(
          `UPDATE devices SET ${fields.map((f) => `${f} = ?`).join(', ')}
            WHERE id = ? AND site_id = ?`,
        )
        .bind(...values, deviceId, siteId),
      db
        .prepare(
          `UPDATE sites SET config_version = config_version + 1
            WHERE id = ? AND EXISTS (SELECT 1 FROM devices WHERE id = ? AND site_id = ?)`,
        )
        .bind(siteId, deviceId, siteId),
    ]);
    changes = res?.meta.changes ?? 0;
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw new HTTPException(409, {
        message: 'A device with this IP already exists at this site',
      });
    }
    throw err;
  }
  if (changes === 0) notFound('Device');
  const row = await db
    .prepare('SELECT * FROM devices WHERE id = ?')
    .bind(deviceId)
    .first<DeviceRow>();
  return c.json(toDevice(row ?? notFound('Device')));
});

/** Deletes several devices in one go (one config bump). Ids not on this site are skipped. */
adminRoutes.post('/sites/:id/devices/delete', async (c) => {
  const db = c.env.DB;
  const siteId = c.req.param('id');
  await getSite(db, c.get('user').company_id, siteId);
  const body = await readJson(c, deleteDevicesRequestSchema);
  const ids = JSON.stringify(body.device_ids);
  const [, res] = await db.batch([
    db
      .prepare(
        `UPDATE sites SET config_version = config_version + 1
          WHERE id = ?1 AND EXISTS (
            SELECT 1 FROM devices WHERE site_id = ?1 AND id IN (SELECT value FROM json_each(?2)))`,
      )
      .bind(siteId, ids),
    db
      .prepare('DELETE FROM devices WHERE site_id = ? AND id IN (SELECT value FROM json_each(?))')
      .bind(siteId, ids),
  ]);
  return c.json<DeleteDevicesResponse>({ deleted: res?.meta.changes ?? 0 });
});

adminRoutes.delete('/sites/:id/devices/:deviceId', async (c) => {
  const db = c.env.DB;
  const { id: siteId, deviceId } = c.req.param();
  await getSite(db, c.get('user').company_id, siteId);
  const [, res] = await db.batch([
    db
      .prepare(
        `UPDATE sites SET config_version = config_version + 1
          WHERE id = ? AND EXISTS (SELECT 1 FROM devices WHERE id = ? AND site_id = ?)`,
      )
      .bind(siteId, deviceId, siteId),
    db.prepare('DELETE FROM devices WHERE id = ? AND site_id = ?').bind(deviceId, siteId),
  ]);
  if ((res?.meta.changes ?? 0) === 0) notFound('Device');
  return c.body(null, 204);
});

// ---------- Overview & events ----------

adminRoutes.get('/overview', async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT s.id, s.name, s.site_status, s.last_heartbeat_at, s.latitude, s.longitude, s.logo_updated_at,
            COUNT(d.id) AS devices_total,
            COALESCE(SUM(d.status = 'up'), 0) AS devices_up,
            COALESCE(SUM(d.status = 'down'), 0) AS devices_down,
            COALESCE(SUM(d.status = 'unknown'), 0) AS devices_unknown
       FROM sites s
       LEFT JOIN devices d ON d.site_id = s.id AND d.enabled = 1
      WHERE s.company_id = ?
      GROUP BY s.id
      ORDER BY s.name`,
  )
    .bind(c.get('user').company_id)
    .all<OverviewSite>();
  return c.json<OverviewResponse>({ sites: results });
});

adminRoutes.get('/events', async (c) => {
  const q = parseWith(eventsQuerySchema, c.req.query());
  const filters: [string, string | number | undefined][] = [
    ['e.site_id IN (SELECT id FROM sites WHERE company_id = ?)', c.get('user').company_id],
    ['e.site_id = ?', q.site_id],
    ['e.device_id = ?', q.device_id],
    ['e.event = ?', q.event],
    ['e.occurred_at >= ?', q.from],
    ['e.occurred_at <= ?', q.to],
  ];
  const active = filters.filter(([, v]) => v !== undefined) as [string, string | number][];
  const where = active.map(([sql]) => sql);
  const params = active.map(([, v]) => v);
  const whereSql = `WHERE ${where.join(' AND ')}`;

  const [count, page] = await c.env.DB.batch([
    c.env.DB.prepare(`SELECT COUNT(*) AS total FROM events e ${whereSql}`).bind(...params),
    c.env.DB.prepare(
      `SELECT e.id, e.site_id, s.name AS site_name, e.device_id, d.name AS device_name,
              d.ip AS device_ip, d.type AS device_type, e.event, e.latency_ms, e.downtime_sec,
              e.occurred_at, e.received_at
         FROM events e
         LEFT JOIN sites s ON s.id = e.site_id
         LEFT JOIN devices d ON d.id = e.device_id
         ${whereSql}
        ORDER BY e.occurred_at DESC, e.id
        LIMIT ? OFFSET ?`,
    ).bind(...params, q.page_size, (q.page - 1) * q.page_size),
  ]);

  return c.json<EventsResponse>({
    items: (page?.results ?? []) as EventRow[],
    total: (count?.results[0] as { total: number } | undefined)?.total ?? 0,
    page: q.page,
    page_size: q.page_size,
  });
});
