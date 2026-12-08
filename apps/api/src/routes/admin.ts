import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import {
  createDeviceRequestSchema,
  createSiteRequestSchema,
  eventsQuerySchema,
  loginRequestSchema,
  updateDeviceRequestSchema,
  updateSiteRequestSchema,
} from '@netwatch/shared';
import type {
  AdminMe,
  Device,
  EventRow,
  EventsResponse,
  OverviewResponse,
  OverviewSite,
  Site,
} from '@netwatch/shared';
import { adminAuth, endAdminSession, startAdminSession } from '../lib/auth';
import { generateInstallKey, hashPassword, verifyPassword } from '../lib/crypto';
import { isUniqueViolation, notFound, parseWith, readJson } from '../lib/http';
import { sendTelegram, testMessage } from '../lib/telegram';
import { reportRoutes } from './reports';
import type { AppEnv, DeviceRow, SiteRow } from '../types';

export const adminRoutes = new Hono<AppEnv>();

// Used to keep login timing similar whether or not the email exists.
let dummyHash: Promise<string> | undefined;

adminRoutes.post('/login', async (c) => {
  const body = await readJson(c, loginRequestSchema);
  const admin = await c.env.DB.prepare(
    'SELECT id, email, password_hash FROM admins WHERE email = ? COLLATE NOCASE',
  )
    .bind(body.email)
    .first<{ id: string; email: string; password_hash: string }>();
  dummyHash ??= hashPassword('not-a-real-password');
  const ok = await verifyPassword(body.password, admin?.password_hash ?? (await dummyHash));
  if (!admin || !ok) throw new HTTPException(401, { message: 'Invalid email or password' });
  await startAdminSession(c, admin.id);
  return c.json<AdminMe>({ id: admin.id, email: admin.email });
});

adminRoutes.post('/logout', (c) => {
  endAdminSession(c);
  return c.json({ ok: true });
});

adminRoutes.use('*', adminAuth);

adminRoutes.route('/reports', reportRoutes);

adminRoutes.get('/me', async (c) => {
  const admin = await c.env.DB.prepare('SELECT id, email FROM admins WHERE id = ?')
    .bind(c.get('adminId'))
    .first<AdminMe>();
  if (!admin) throw new HTTPException(401, { message: 'Unauthorized' });
  return c.json(admin);
});

// ---------- Sites ----------

const toSite = (r: SiteRow): Site => ({ ...r });
const toDevice = (r: DeviceRow): Device => ({ ...r, enabled: r.enabled === 1 });

async function getSite(db: D1Database, id: string): Promise<SiteRow> {
  const site = await db.prepare('SELECT * FROM sites WHERE id = ?').bind(id).first<SiteRow>();
  return site ?? notFound('Site');
}

adminRoutes.get('/sites', async (c) => {
  const { results } = await c.env.DB.prepare('SELECT * FROM sites ORDER BY name').all<SiteRow>();
  return c.json(results.map(toSite));
});

adminRoutes.post('/sites', async (c) => {
  const body = await readJson(c, createSiteRequestSchema);
  const id = crypto.randomUUID();
  await c.env.DB.prepare(
    `INSERT INTO sites (id, name, install_key, telegram_chat_id, ping_interval_sec,
                        ping_timeout_ms, fail_threshold, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      body.name,
      generateInstallKey(),
      body.telegram_chat_id ?? null,
      body.ping_interval_sec ?? 30,
      body.ping_timeout_ms ?? 1000,
      body.fail_threshold ?? 3,
      Date.now(),
    )
    .run();
  return c.json(toSite(await getSite(c.env.DB, id)), 201);
});

adminRoutes.get('/sites/:id', async (c) =>
  c.json(toSite(await getSite(c.env.DB, c.req.param('id')))),
);

const SITE_FIELDS = [
  'name',
  'telegram_chat_id',
  'ping_interval_sec',
  'ping_timeout_ms',
  'fail_threshold',
] as const;

adminRoutes.patch('/sites/:id', async (c) => {
  const id = c.req.param('id');
  const body = await readJson(c, updateSiteRequestSchema);
  const fields = SITE_FIELDS.filter((f) => body[f] !== undefined);
  const res = await c.env.DB.prepare(
    `UPDATE sites SET ${fields.map((f) => `${f} = ?`).join(', ')},
            config_version = config_version + 1
      WHERE id = ?`,
  )
    .bind(...fields.map((f) => body[f] ?? null), id)
    .run();
  if (res.meta.changes === 0) notFound('Site');
  return c.json(toSite(await getSite(c.env.DB, id)));
});

adminRoutes.delete('/sites/:id', async (c) => {
  const res = await c.env.DB.prepare('DELETE FROM sites WHERE id = ?')
    .bind(c.req.param('id'))
    .run();
  if (res.meta.changes === 0) notFound('Site');
  return c.body(null, 204);
});

adminRoutes.post('/sites/:id/rotate-key', async (c) => {
  const id = c.req.param('id');
  const res = await c.env.DB.prepare('UPDATE sites SET install_key = ? WHERE id = ?')
    .bind(generateInstallKey(), id)
    .run();
  if (res.meta.changes === 0) notFound('Site');
  return c.json(toSite(await getSite(c.env.DB, id)));
});

adminRoutes.post('/sites/:id/telegram-test', async (c) => {
  const site = await getSite(c.env.DB, c.req.param('id'));
  if (!site.telegram_chat_id) {
    throw new HTTPException(400, { message: 'Site has no Telegram chat ID' });
  }
  if (!c.env.TELEGRAM_BOT_TOKEN) {
    throw new HTTPException(503, { message: 'TELEGRAM_BOT_TOKEN is not configured' });
  }
  const result = await sendTelegram(c.env, site.telegram_chat_id, testMessage(site.name));
  if (!result.ok) throw new HTTPException(502, { message: `Telegram error: ${result.error}` });
  return c.json({ ok: true });
});

// ---------- Devices (every change bumps the site's config_version in the same batch) ----------

const bumpVersion = (db: D1Database, siteId: string) =>
  db.prepare('UPDATE sites SET config_version = config_version + 1 WHERE id = ?').bind(siteId);

adminRoutes.get('/sites/:id/devices', async (c) => {
  const site = await getSite(c.env.DB, c.req.param('id'));
  const { results } = await c.env.DB.prepare(
    'SELECT * FROM devices WHERE site_id = ? ORDER BY name',
  )
    .bind(site.id)
    .all<DeviceRow>();
  return c.json(results.map(toDevice));
});

adminRoutes.post('/sites/:id/devices', async (c) => {
  const db = c.env.DB;
  const site = await getSite(db, c.req.param('id'));
  const body = await readJson(c, createDeviceRequestSchema);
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

adminRoutes.patch('/sites/:id/devices/:deviceId', async (c) => {
  const db = c.env.DB;
  const { id: siteId, deviceId } = c.req.param();
  const body = await readJson(c, updateDeviceRequestSchema);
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

adminRoutes.delete('/sites/:id/devices/:deviceId', async (c) => {
  const db = c.env.DB;
  const { id: siteId, deviceId } = c.req.param();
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
    `SELECT s.id, s.name, s.site_status, s.last_heartbeat_at,
            COUNT(d.id) AS devices_total,
            COALESCE(SUM(d.status = 'up'), 0) AS devices_up,
            COALESCE(SUM(d.status = 'down'), 0) AS devices_down,
            COALESCE(SUM(d.status = 'unknown'), 0) AS devices_unknown
       FROM sites s
       LEFT JOIN devices d ON d.site_id = s.id AND d.enabled = 1
      GROUP BY s.id
      ORDER BY s.name`,
  ).all<OverviewSite>();
  return c.json<OverviewResponse>({ sites: results });
});

adminRoutes.get('/events', async (c) => {
  const q = parseWith(eventsQuerySchema, c.req.query());
  const filters: [string, string | number | undefined][] = [
    ['e.site_id = ?', q.site_id],
    ['e.device_id = ?', q.device_id],
    ['e.event = ?', q.event],
    ['e.occurred_at >= ?', q.from],
    ['e.occurred_at <= ?', q.to],
  ];
  const active = filters.filter(([, v]) => v !== undefined) as [string, string | number][];
  const where = active.map(([sql]) => sql);
  const params = active.map(([, v]) => v);
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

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
