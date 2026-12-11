import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { defaultDevicesRequestSchema, deviceTypeRequestSchema } from '@netwatch/shared';
import type { DefaultDevice, DeviceTypeInfo } from '@netwatch/shared';
import { requireOwner } from '../lib/auth';
import { notFound, readJson } from '../lib/http';
import type { AppEnv } from '../types';

/** Company device types and the default devices new sites start with. */
export const deviceSettingsRoutes = new Hono<AppEnv>();

const COMPANY_SITES = 'SELECT id FROM sites WHERE company_id = ?';

async function listTypes(db: D1Database, companyId: string): Promise<DeviceTypeInfo[]> {
  const { results } = await db
    .prepare(
      `SELECT t.name,
              (SELECT COUNT(*) FROM devices d
                WHERE d.type = t.name AND d.site_id IN (${COMPANY_SITES}))
            + (SELECT COUNT(*) FROM default_devices dd
                WHERE dd.company_id = t.company_id AND dd.type = t.name) AS device_count
         FROM device_types t
        WHERE t.company_id = ?
        ORDER BY t.position, t.name`,
    )
    .bind(companyId, companyId)
    .all<DeviceTypeInfo>();
  return results;
}

deviceSettingsRoutes.get('/device-types', async (c) =>
  c.json(await listTypes(c.env.DB, c.get('user').company_id)),
);

deviceSettingsRoutes.post('/device-types', async (c) => {
  requireOwner(c);
  const { name } = await readJson(c, deviceTypeRequestSchema);
  const companyId = c.get('user').company_id;
  const res = await c.env.DB.prepare(
    `INSERT INTO device_types (company_id, name, position, created_at)
     SELECT ?1, ?2, COALESCE(MAX(position), 0) + 1, ?3 FROM device_types WHERE company_id = ?1
     ON CONFLICT DO NOTHING`,
  )
    .bind(companyId, name, Date.now())
    .run();
  if (res.meta.changes === 0) throw new HTTPException(409, { message: `"${name}" already exists` });
  return c.json(await listTypes(c.env.DB, companyId), 201);
});

/** Renames a type and every device, default device and site config that uses it. */
deviceSettingsRoutes.patch('/device-types/:name', async (c) => {
  requireOwner(c);
  const db = c.env.DB;
  const companyId = c.get('user').company_id;
  const from = c.req.param('name');
  const { name: to } = await readJson(c, deviceTypeRequestSchema);
  const current = await db
    .prepare('SELECT name FROM device_types WHERE company_id = ? AND name = ?')
    .bind(companyId, from)
    .first<{ name: string }>();
  if (!current) notFound('Device type');
  const clash = await db
    .prepare('SELECT name FROM device_types WHERE company_id = ? AND name = ?')
    .bind(companyId, to)
    .first<{ name: string }>();
  // A clash with itself is fine: that is a change of capitals only.
  if (clash && clash.name.toLowerCase() !== current.name.toLowerCase()) {
    throw new HTTPException(409, { message: `"${to}" already exists` });
  }
  await db.batch([
    db
      .prepare(
        `UPDATE sites SET config_version = config_version + 1
          WHERE company_id = ? AND id IN (SELECT site_id FROM devices WHERE type = ?)`,
      )
      .bind(companyId, current.name),
    db
      .prepare(`UPDATE devices SET type = ? WHERE type = ? AND site_id IN (${COMPANY_SITES})`)
      .bind(to, current.name, companyId),
    db
      .prepare('UPDATE default_devices SET type = ? WHERE company_id = ? AND type = ?')
      .bind(to, companyId, current.name),
    db
      .prepare(
        `UPDATE telegram_topics SET device_type = ? WHERE device_type = ? AND site_id IN (${COMPANY_SITES})`,
      )
      .bind(to, current.name, companyId),
    db
      .prepare('UPDATE device_types SET name = ? WHERE company_id = ? AND name = ?')
      .bind(to, companyId, current.name),
  ]);
  return c.json(await listTypes(db, companyId));
});

deviceSettingsRoutes.delete('/device-types/:name', async (c) => {
  requireOwner(c);
  const db = c.env.DB;
  const companyId = c.get('user').company_id;
  const types = await listTypes(db, companyId);
  const type = types.find((t) => t.name.toLowerCase() === c.req.param('name').toLowerCase());
  if (!type) notFound('Device type');
  if (type.device_count > 0) {
    throw new HTTPException(409, {
      message: `"${type.name}" is used by ${type.device_count} device(s); change them to another type first`,
    });
  }
  if (types.length === 1)
    throw new HTTPException(409, { message: 'Keep at least one device type' });
  await db
    .prepare('DELETE FROM device_types WHERE company_id = ? AND name = ?')
    .bind(companyId, type.name)
    .run();
  return c.body(null, 204);
});

async function listDefaults(db: D1Database, companyId: string): Promise<DefaultDevice[]> {
  const { results } = await db
    .prepare(
      'SELECT id, name, ip, type FROM default_devices WHERE company_id = ? ORDER BY position, name',
    )
    .bind(companyId)
    .all<DefaultDevice>();
  return results;
}

deviceSettingsRoutes.get('/default-devices', async (c) =>
  c.json(await listDefaults(c.env.DB, c.get('user').company_id)),
);

/** Replaces the whole list. Types must exist (matched case-insensitively). */
deviceSettingsRoutes.put('/default-devices', async (c) => {
  requireOwner(c);
  const db = c.env.DB;
  const companyId = c.get('user').company_id;
  const { devices } = await readJson(c, defaultDevicesRequestSchema);
  const types = new Map(
    (await listTypes(db, companyId)).map((t) => [t.name.toLowerCase(), t.name] as const),
  );
  const rows = devices.map((d) => {
    const type = types.get(d.type.toLowerCase());
    if (!type) throw new HTTPException(400, { message: `Unknown device type "${d.type}"` });
    return { ...d, type };
  });
  await db.batch([
    db.prepare('DELETE FROM default_devices WHERE company_id = ?').bind(companyId),
    ...rows.map((d, i) =>
      db
        .prepare(
          'INSERT INTO default_devices (id, company_id, name, ip, type, position) VALUES (?, ?, ?, ?, ?, ?)',
        )
        .bind(crypto.randomUUID(), companyId, d.name, d.ip, d.type, i + 1),
    ),
  ]);
  return c.json(await listDefaults(db, companyId));
});
