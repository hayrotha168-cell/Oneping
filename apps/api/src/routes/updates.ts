import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { approveUpdateSchema, isEsp32Agent } from '@netwatch/shared';
import type { AgentVersionSite, AgentVersionsResponse } from '@netwatch/shared';
import { requireOwner } from '../lib/auth';
import { notFound, readJson } from '../lib/http';
import { releases } from '../lib/releases';
import type { AppEnv } from '../types';

/** Agent version manager (mounted under /api/admin, so userAuth already ran). */
export const updateRoutes = new Hono<AppEnv>();

updateRoutes.get('/agent-versions', async (c) => {
  const [latest, firmware, rows] = await Promise.all([
    releases.latest(c.env),
    releases.firmware(c.env),
    c.env.DB.prepare(
      `SELECT s.id, s.name, s.site_status, s.last_heartbeat_at, s.agent_update_to AS update_to, s.agent_update_force AS update_force,
              a.version AS agent_version, a.hostname, a.local_ip, a.public_ip
         FROM sites s
         LEFT JOIN agents a ON a.id = (
           SELECT id FROM agents WHERE site_id = s.id AND revoked = 0
            ORDER BY created_at DESC LIMIT 1)
        WHERE s.company_id = ?
        ORDER BY s.name`,
    )
      .bind(c.get('user').company_id)
      .all<Omit<AgentVersionSite, 'update_force'> & { update_force: number }>(),
  ]);
  const exe = latest?.files.find((f) => f.kind === 'exe');
  return c.json<AgentVersionsResponse>({
    latest:
      latest && exe
        ? {
            version: latest.version,
            notes: latest.notes ?? '',
            built_at: latest.built_at,
            size: exe.size,
          }
        : null,
    firmware: firmware && {
      version: firmware.version,
      notes: firmware.notes ?? '',
      built_at: firmware.built_at,
      size: Math.max(0, ...firmware.files.map((f) => f.size)),
    },
    sites: rows.results.map((r) => ({ ...r, update_force: r.update_force === 1 })),
  });
});

updateRoutes.post('/agent-updates', async (c) => {
  requireOwner(c);
  const body = await readJson(c, approveUpdateSchema);
  // The version says which kind it is for: ESP32 firmware ends with "-esp32".
  const esp32 = isEsp32Agent(body.version);
  const latest = await (esp32 ? releases.firmware(c.env) : releases.latest(c.env));
  if (!latest || latest.version !== body.version) {
    throw new HTTPException(409, { message: 'Only the latest published version can be approved' });
  }
  const { meta } = await c.env.DB.prepare(
    `UPDATE sites SET agent_update_to = ?1, agent_update_force = ?4
      WHERE company_id = ?2 AND id IN (SELECT value FROM json_each(?3))
        AND COALESCE((SELECT version LIKE '%-esp32' FROM agents
                       WHERE site_id = sites.id AND revoked = 0
                       ORDER BY created_at DESC LIMIT 1), 0) = ?5`,
  )
    .bind(
      body.version,
      c.get('user').company_id,
      JSON.stringify(body.site_ids),
      // Nobody can click "Install now" on a board, so firmware is always forced.
      body.force || esp32 ? 1 : 0,
      esp32 ? 1 : 0,
    )
    .run();
  return c.json({ updated: meta.changes });
});

updateRoutes.delete('/agent-updates/:siteId', async (c) => {
  requireOwner(c);
  const { meta } = await c.env.DB.prepare(
    'UPDATE sites SET agent_update_to = NULL, agent_update_force = 0 WHERE id = ? AND company_id = ?',
  )
    .bind(c.req.param('siteId'), c.get('user').company_id)
    .run();
  if (meta.changes === 0) notFound('Site');
  return c.body(null, 204);
});
