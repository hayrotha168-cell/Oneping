import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import {
  AGENT_UPDATE_GRACE_MS,
  agentEventsRequestSchema,
  canUpdateAgent,
  heartbeatRequestSchema,
  isEsp32Agent,
  registerRequestSchema,
} from '@netwatch/shared';
import type {
  AgentConfigResponse,
  AgentEventsResponse,
  AgentUpdateResponse,
  HeartbeatResponse,
  RegisterResponse,
} from '@netwatch/shared';
import { agentAuth } from '../lib/auth';
import { agentPairRoutes } from './pairing';
import { agentScanRoutes, pendingScanFor } from './scans';
import { downloadUrl, releases } from '../lib/releases';
import { claimRestart } from '../lib/restart';
import type { RestartFields } from '../lib/restart';
import { SHUTDOWN_FAILED_AFTER_MS, claimShutdown } from '../lib/shutdown';
import type { ShutdownFields } from '../lib/shutdown';
import { newAgent } from '../lib/agents';
import { normalizeInstallKey } from '../lib/crypto';
import { insertEvents } from '../lib/events';
import { readJson } from '../lib/http';
import {
  deviceDownMessage,
  deviceUnstableMessage,
  deviceUpMessage,
  sendSiteAlert,
  sendTelegram,
  siteOnlineMessage,
} from '../lib/telegram';
import type { AppEnv, DeviceRow, SiteRow } from '../types';

export const agentRoutes = new Hono<AppEnv>();

agentRoutes.post('/register', async (c) => {
  const body = await readJson(c, registerRequestSchema);
  const site = await c.env.DB.prepare('SELECT id FROM sites WHERE install_key = ?')
    .bind(normalizeInstallKey(body.install_key))
    .first<{ id: string }>();
  if (!site) throw new HTTPException(401, { message: 'Invalid install key' });

  const agent = await newAgent(c.env.DB, site.id, body);
  await agent.insert.run();
  return c.json<RegisterResponse>(agent.response, 201);
});

agentRoutes.route('/pair', agentPairRoutes);

agentRoutes.use('/config', agentAuth);
agentRoutes.use('/events', agentAuth);
agentRoutes.use('/heartbeat', agentAuth);
agentRoutes.use('/update', agentAuth);
agentRoutes.use('/updating', agentAuth);
agentRoutes.use('/shutting-down', agentAuth);
agentRoutes.use('/scans/*', agentAuth);
agentRoutes.route('/scans', agentScanRoutes);

/**
 * The update this agent may install: the version an owner approved for its site, when it is the
 * published installer and newer than `current`. 204 = nothing to do. Tauri updater format.
 */
/** A forced update is approved for the site and newer than the agent's version. */
async function forcedUpdateWaiting(db: D1Database, siteId: string, current: string) {
  const site = await db
    .prepare('SELECT agent_update_to, agent_update_force FROM sites WHERE id = ?')
    .bind(siteId)
    .first<Pick<SiteRow, 'agent_update_to' | 'agent_update_force'>>();
  return (
    site?.agent_update_force === 1 &&
    !!site.agent_update_to &&
    canUpdateAgent(current, site.agent_update_to)
  );
}

agentRoutes.get('/update', async (c) => {
  const { site_id } = c.get('agent');
  const current = c.req.query('current') ?? '0';
  const esp32 = isEsp32Agent(current);
  const [site, latest, firmware] = await Promise.all([
    c.env.DB.prepare('SELECT agent_update_to, agent_update_force FROM sites WHERE id = ?')
      .bind(site_id)
      .first<Pick<SiteRow, 'agent_update_to' | 'agent_update_force'>>(),
    esp32 ? null : releases.latest(c.env),
    esp32 ? releases.firmware(c.env) : null,
  ]);
  const target = site?.agent_update_to;
  const forced = site?.agent_update_force === 1;
  if (esp32) {
    const image = firmware?.files.find((f) => f.board === c.req.query('board'));
    if (
      !target ||
      !firmware ||
      !image ||
      firmware.version !== target ||
      !canUpdateAgent(current, target)
    ) {
      return c.body(null, 204);
    }
    await markUpdating(c.env.DB, site_id);
    return c.json<AgentUpdateResponse>({
      version: firmware.version,
      url: downloadUrl(c.env, image),
      signature: '',
      notes: firmware.notes ?? '',
      pub_date: new Date(firmware.built_at).toISOString(),
      force: true,
      size: image.size,
      sha256: image.sha256,
    });
  }
  const exe = latest?.files.find((f) => f.kind === 'exe');
  if (
    !target ||
    !latest ||
    !exe?.signature ||
    latest.version !== target ||
    !canUpdateAgent(current, target)
  ) {
    return c.body(null, 204);
  }
  // A forced update installs right after this check (agents 0.1.5 do not call /updating).
  if (forced) await markUpdating(c.env.DB, site_id);
  return c.json<AgentUpdateResponse>({
    version: latest.version,
    url: downloadUrl(c.env, exe),
    signature: exe.signature,
    notes: latest.notes ?? '',
    pub_date: new Date(latest.built_at).toISOString(),
    force: forced,
  });
});

/** Holds the site-offline alert while this agent installs an update and restarts. */
async function markUpdating(db: D1Database, siteId: string) {
  await db
    .prepare('UPDATE sites SET agent_updating_until = ? WHERE id = ?')
    .bind(Date.now() + AGENT_UPDATE_GRACE_MS, siteId)
    .run();
}

/** Agents 0.1.6+ call this right before installing an update. */
agentRoutes.post('/updating', async (c) => {
  await markUpdating(c.env.DB, c.get('agent').site_id);
  return c.body(null, 204);
});

/** Agents 0.1.13+ call this right before a scheduled shutdown: going offline is then no alert. */
agentRoutes.post('/shutting-down', async (c) => {
  await c.env.DB.prepare('UPDATE sites SET agent_shutdown_at = ? WHERE id = ?')
    .bind(Date.now(), c.get('agent').site_id)
    .run();
  return c.body(null, 204);
});

agentRoutes.get('/config', async (c) => {
  const { site_id } = c.get('agent');
  const site = await c.env.DB.prepare(
    `SELECT name, config_version, ping_interval_sec, ping_timeout_ms, fail_threshold,
            unstable_window, unstable_fails FROM sites WHERE id = ?`,
  )
    .bind(site_id)
    .first<
      Pick<
        SiteRow,
        | 'name'
        | 'config_version'
        | 'ping_interval_sec'
        | 'ping_timeout_ms'
        | 'fail_threshold'
        | 'unstable_window'
        | 'unstable_fails'
      >
    >();
  if (!site) throw new HTTPException(401, { message: 'Site no longer exists' });

  const v = Number(c.req.query('v'));
  if (Number.isInteger(v) && v === site.config_version) return c.body(null, 304);

  const { results } = await c.env.DB.prepare(
    'SELECT id, name, ip, type FROM devices WHERE site_id = ? AND enabled = 1 ORDER BY name',
  )
    .bind(site_id)
    .all<Pick<DeviceRow, 'id' | 'name' | 'ip' | 'type'>>();

  return c.json<AgentConfigResponse>({
    version: site.config_version,
    site_name: site.name,
    settings: {
      interval: site.ping_interval_sec,
      timeout: site.ping_timeout_ms,
      threshold: site.fail_threshold,
      unstable_window: site.unstable_window,
      unstable_fails: Math.min(site.unstable_fails, site.unstable_window),
    },
    devices: results,
  });
});

agentRoutes.post('/events', async (c) => {
  const { site_id } = c.get('agent');
  const body = await readJson(c, agentEventsRequestSchema);
  const now = Date.now();
  const events = [...body.events].sort((a, b) => a.occurred_at - b.occurred_at);

  const inserted = await insertEvents(
    c.env.DB,
    site_id,
    events.map((e) => ({
      id: e.id,
      device_id: e.device_id,
      event: e.event,
      latency_ms: e.event === 'DOWN' ? null : (e.latency_ms ?? null),
      downtime_sec: e.event === 'UP' ? (e.downtime_sec ?? null) : null,
      occurred_at: e.occurred_at,
    })),
    now,
  );
  const fresh = events.filter((e) => inserted.has(e.id));

  if (fresh.length > 0) {
    // Apply only the latest new event per device to its current status.
    const latest = new Map<string, (typeof fresh)[number]>();
    for (const e of fresh) latest.set(e.device_id, e);
    await c.env.DB.prepare(
      `UPDATE devices SET
         status = CASE json_extract(j.value, '$.event')
                    WHEN 'UP' THEN 'up' WHEN 'UNSTABLE' THEN 'unstable' ELSE 'down' END,
         latency_ms = CASE json_extract(j.value, '$.event')
                        WHEN 'DOWN' THEN NULL ELSE json_extract(j.value, '$.latency_ms') END,
         last_seen_at = CASE json_extract(j.value, '$.event')
                          WHEN 'DOWN' THEN devices.last_seen_at ELSE max(coalesce(devices.last_seen_at, 0),
                                             json_extract(j.value, '$.occurred_at')) END
       FROM json_each(?2) AS j
       WHERE devices.site_id = ?1 AND devices.id = json_extract(j.value, '$.device_id')`,
    )
      .bind(site_id, JSON.stringify([...latest.values()]))
      .run();

    const [site, devices, topics] = await Promise.all([
      c.env.DB.prepare('SELECT name, telegram_chat_id, telegram_thread_id FROM sites WHERE id = ?')
        .bind(site_id)
        .first<Pick<SiteRow, 'name' | 'telegram_chat_id' | 'telegram_thread_id'>>(),
      c.env.DB.prepare('SELECT id, name, ip, type FROM devices WHERE site_id = ?')
        .bind(site_id)
        .all<Pick<DeviceRow, 'id' | 'name' | 'ip' | 'type'>>(),
      c.env.DB.prepare(
        'SELECT device_type, chat_id, thread_id FROM telegram_topics WHERE site_id = ?',
      )
        .bind(site_id)
        .all<{ device_type: string; chat_id: string; thread_id: number }>(),
    ]);
    if (site) {
      const byId = new Map(devices.results.map((d) => [d.id, d]));
      const topicOf = new Map(topics.results.map((t) => [t.device_type.toLowerCase(), t]));
      const messages = fresh.flatMap((e) => {
        const d = byId.get(e.device_id);
        if (!d) return [];
        const text =
          e.event === 'DOWN'
            ? deviceDownMessage(site.name, d, e.occurred_at)
            : e.event === 'UNSTABLE'
              ? deviceUnstableMessage(site.name, d, e.occurred_at)
              : deviceUpMessage(site.name, d, e.downtime_sec ?? null);
        return [{ text, topic: topicOf.get(d.type.toLowerCase()) }];
      });
      c.executionCtx.waitUntil(
        (async () => {
          for (const { text, topic } of messages) {
            // A device type with a topic goes there; if the topic was deleted, to the alert log.
            const sent = topic
              ? await sendTelegram(c.env, topic.chat_id, text, topic.thread_id)
              : undefined;
            if (!sent?.ok) await sendSiteAlert(c.env, site, text);
          }
        })(),
      );
    }
  }

  return c.json<AgentEventsResponse>({ accepted: events.map((e) => e.id) });
});

agentRoutes.post('/heartbeat', async (c) => {
  const agent = c.get('agent');
  const body = await readJson(c, heartbeatRequestSchema);
  const now = Date.now();
  const db = c.env.DB;

  const [cameBack, , , siteRes] = await db.batch([
    db
      .prepare(
        `UPDATE sites SET site_status = 'online'
          WHERE id = ? AND site_status = 'offline'
          RETURNING name, telegram_chat_id, telegram_thread_id, offline_alert,
                    agent_shutdown_at`,
      )
      .bind(agent.site_id),
    db
      .prepare(
        `UPDATE devices SET
           status = json_extract(j.value, '$.status'),
           latency_ms = json_extract(j.value, '$.latency_ms'),
           last_seen_at = CASE json_extract(j.value, '$.status')
                            WHEN 'up' THEN ?2 ELSE devices.last_seen_at END
         FROM json_each(?3) AS j
         WHERE devices.site_id = ?1 AND devices.id = json_extract(j.value, '$.device_id')`,
      )
      .bind(agent.site_id, now, JSON.stringify(body.statuses)),
    db
      .prepare(
        `UPDATE agents SET version = ?1, public_ip = COALESCE(?2, public_ip),
           local_ip = COALESCE(?3, local_ip), hostname = COALESCE(?4, hostname)
          WHERE id = ?5`,
      )
      .bind(
        body.agent_version,
        c.req.header('CF-Connecting-IP') ?? null,
        body.local_ip ?? null,
        body.hostname ?? null,
        agent.id,
      ),
    db
      .prepare(
        `UPDATE sites SET last_heartbeat_at = ?1, site_status = 'online',
           agent_shutdown_at = CASE WHEN agent_shutdown_at > ?3 THEN agent_shutdown_at END
          WHERE id = ?2
          RETURNING config_version, agent_restart_at, auto_restart_time, last_auto_restart_at,
                    auto_shutdown_time, last_auto_shutdown_at`,
      )
      .bind(now, agent.site_id, now - SHUTDOWN_FAILED_AFTER_MS),
  ]);

  const site = siteRes?.results[0] as
    (RestartFields & ShutdownFields & { config_version: number }) | undefined;
  if (!site) throw new HTTPException(401, { message: 'Site no longer exists' });

  const back = cameBack?.results[0] as
    | Pick<
        SiteRow,
        'name' | 'telegram_chat_id' | 'telegram_thread_id' | 'offline_alert' | 'agent_shutdown_at'
      >
    | undefined;
  if (back) {
    await insertEvents(
      db,
      agent.site_id,
      [
        {
          id: crypto.randomUUID(),
          device_id: null,
          event: 'SITE_ONLINE',
          latency_ms: null,
          downtime_sec: null,
          occurred_at: now,
        },
      ],
      now,
    );
    // Back after a planned shutdown: no offline alert was sent either.
    if (back.offline_alert === 1 && back.agent_shutdown_at === null)
      c.executionCtx.waitUntil(sendSiteAlert(c.env, back, siteOnlineMessage(back.name)));
  }

  const shutdown = await claimShutdown(db, agent.site_id, site, body.agent_version, now);
  return c.json<HeartbeatResponse>({
    ok: true,
    config_version: site.config_version,
    scan: await pendingScanFor(db, agent.site_id),
    update_now: await forcedUpdateWaiting(db, agent.site_id, body.agent_version),
    // A restart now would lose the countdown on the PC.
    restart: !shutdown && (await claimRestart(db, agent.site_id, site, body.agent_version, now)),
    shutdown,
  });
});
