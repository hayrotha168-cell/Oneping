import { env } from 'cloudflare:test';
import { siteOnlineMessage } from '../src/lib/telegram';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentConfigResponse, HeartbeatResponse } from '@netwatch/shared';
import { call, json, mockTelegram, setupSite } from './helpers';
import { vi } from 'vitest';

afterEach(() => vi.restoreAllMocks());

describe('POST /api/agent/register', () => {
  it('returns a token once and stores only its hash', async () => {
    const f = await setupSite();
    expect(f.token.startsWith(`${f.agentId}.`)).toBe(true);
    const row = await env.DB.prepare('SELECT token_hash, hostname FROM agents WHERE id = ?')
      .bind(f.agentId)
      .first<{ token_hash: string; hostname: string }>();
    expect(row?.hostname).toBe('PC-01');
    expect(row?.token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(row?.token_hash).not.toContain(f.token);
  });

  it('accepts a lower-case install key', async () => {
    const f = await setupSite();
    const res = await call('/api/agent/register', {
      body: { install_key: f.installKey.toLowerCase(), hostname: 'PC-02', version: '0.1.0' },
    });
    expect(res.status).toBe(201);
  });

  it('rejects an unknown install key', async () => {
    const res = await call('/api/agent/register', {
      body: { install_key: 'NOPE-NOPE-NOPE-NOPE', hostname: 'x', version: '1' },
    });
    expect(res.status).toBe(401);
  });

  it('validates the body', async () => {
    const res = await call('/api/agent/register', { body: { hostname: 'x' } });
    expect(res.status).toBe(400);
  });
});

describe('agent auth', () => {
  it('rejects missing, wrong and revoked tokens', async () => {
    const f = await setupSite();
    expect((await call('/api/agent/config')).status).toBe(401);
    expect((await call('/api/agent/config', { token: `${f.agentId}.wrong` })).status).toBe(401);
    await env.DB.prepare('UPDATE agents SET revoked = 1 WHERE id = ?').bind(f.agentId).run();
    expect((await call('/api/agent/config', { token: f.token })).status).toBe(401);
  });
});

describe('GET /api/agent/config', () => {
  it('returns settings and enabled devices, then 304 for the same version', async () => {
    const f = await setupSite();
    await call(`/api/admin/sites/${f.siteId}/devices/${f.deviceIds[1]}`, {
      method: 'PATCH',
      cookie: f.cookie,
      body: { enabled: false },
    });
    const res = await call('/api/agent/config', { token: f.token });
    expect(res.status).toBe(200);
    const cfg = await json<AgentConfigResponse>(res);
    expect(cfg.settings).toEqual({
      interval: 30,
      timeout: 1000,
      threshold: 3,
      unstable_window: 5,
      unstable_fails: 2,
    });
    expect(cfg.site_name).toBe('Test Site');
    expect(cfg.devices.map((d) => d.id)).toEqual([f.deviceIds[0]]);

    const same = await call(`/api/agent/config?v=${cfg.version}`, { token: f.token });
    expect(same.status).toBe(304);
    const old = await call(`/api/agent/config?v=${cfg.version - 1}`, { token: f.token });
    expect(old.status).toBe(200);
  });
});

describe('POST /api/agent/events', () => {
  it('stores events idempotently, updates device status and alerts once', async () => {
    const f = await setupSite();
    const tg = mockTelegram();
    const t0 = Date.UTC(2026, 0, 15, 3, 0); // 10:00 in Phnom Penh
    const down = {
      id: crypto.randomUUID(),
      device_id: f.deviceIds[0],
      event: 'DOWN',
      occurred_at: t0,
    };
    const up = {
      id: crypto.randomUUID(),
      device_id: f.deviceIds[0],
      event: 'UP',
      latency_ms: 4,
      downtime_sec: 4320,
      occurred_at: t0 + 4_320_000,
    };

    const res = await call('/api/agent/events', { token: f.token, body: { events: [up, down] } });
    expect(res.status).toBe(200);
    expect((await json<{ accepted: string[] }>(res)).accepted.sort()).toEqual(
      [down.id, up.id].sort(),
    );

    const device = await env.DB.prepare('SELECT status, latency_ms FROM devices WHERE id = ?')
      .bind(f.deviceIds[0])
      .first<{ status: string; latency_ms: number }>();
    expect(device).toEqual({ status: 'up', latency_ms: 4 });

    expect(tg.texts()).toEqual([
      '🏢 Test Site\n🔴 Router (Router) បានដាច់ · 10.0.0.1 · 2026-01-15 10:00 (Asia/Phnom_Penh)\nRouter (Router) is DOWN · 10.0.0.1 · 2026-01-15 10:00 (Asia/Phnom_Penh)',
      '🏢 Test Site\n🟢 Router (Router) ដំណើរការវិញ · 10.0.0.1 · ដាច់អស់ 1h 12m\nRouter (Router) is back UP · 10.0.0.1 · down for 1h 12m',
    ]);
    expect(String(tg.spy.mock.calls[0]?.[0])).toContain('/bottest-bot-token/sendMessage');

    // Re-sending the same batch (agent retry) is accepted but stores and alerts nothing new.
    const again = await call('/api/agent/events', { token: f.token, body: { events: [down, up] } });
    expect(again.status).toBe(200);
    expect(tg.texts()).toHaveLength(2);
    const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM events').first<{ n: number }>();
    expect(count?.n).toBe(2);
  });

  it('stores UNSTABLE, marks the device unstable and alerts it', async () => {
    const f = await setupSite();
    const tg = mockTelegram();
    const t0 = Date.UTC(2026, 0, 15, 3, 0); // 10:00 in Phnom Penh
    const res = await call('/api/agent/events', {
      token: f.token,
      body: {
        events: [
          {
            id: crypto.randomUUID(),
            device_id: f.deviceIds[0],
            event: 'UNSTABLE',
            latency_ms: 12,
            occurred_at: t0,
          },
        ],
      },
    });
    expect(res.status).toBe(200);
    const device = await env.DB.prepare(
      'SELECT status, latency_ms, last_seen_at FROM devices WHERE id = ?',
    )
      .bind(f.deviceIds[0])
      .first<{ status: string; latency_ms: number; last_seen_at: number }>();
    expect(device).toEqual({ status: 'unstable', latency_ms: 12, last_seen_at: t0 });
    expect(tg.texts()).toEqual([
      '🏢 Test Site\n🟡 Router (Router) មិនស្ថិរភាព (ping បាត់ខ្លះ) · 10.0.0.1 · 2026-01-15 10:00 (Asia/Phnom_Penh)\nRouter (Router) is UNSTABLE (some pings lost) · 10.0.0.1 · 2026-01-15 10:00 (Asia/Phnom_Penh)',
    ]);
    const hb = await call('/api/agent/heartbeat', {
      token: f.token,
      body: {
        agent_version: '0.1.11',
        statuses: [{ device_id: f.deviceIds[0], status: 'unstable', latency_ms: 9 }],
      },
    });
    expect(hb.status).toBe(200);
  });

  it('saves the unstable settings and rejects more fails than pings', async () => {
    const f = await setupSite();
    const ok = await call(`/api/admin/sites/${f.siteId}`, {
      method: 'PATCH',
      cookie: f.cookie,
      body: { unstable_window: 6, unstable_fails: 3 },
    });
    expect(ok.status).toBe(200);
    expect(await json<{ unstable_window: number; unstable_fails: number }>(ok)).toMatchObject({
      unstable_window: 6,
      unstable_fails: 3,
    });
    const bad = await call(`/api/admin/sites/${f.siteId}`, {
      method: 'PATCH',
      cookie: f.cookie,
      body: { unstable_window: 3, unstable_fails: 4 },
    });
    expect(bad.status).toBe(400);
  });

  it('rejects batches over 500 and bad events', async () => {
    const f = await setupSite();
    const mk = () => ({
      id: crypto.randomUUID(),
      device_id: f.deviceIds[0],
      event: 'DOWN',
      occurred_at: 1,
    });
    const big = await call('/api/agent/events', {
      token: f.token,
      body: { events: Array.from({ length: 501 }, mk) },
    });
    expect(big.status).toBe(400);
    const bad = await call('/api/agent/events', {
      token: f.token,
      body: { events: [{ ...mk(), event: 'SITE_OFFLINE' }] },
    });
    expect(bad.status).toBe(400);
  });

  it('accepts a full batch of 500', async () => {
    const f = await setupSite();
    mockTelegram();
    const events = Array.from({ length: 500 }, (_, i) => ({
      id: crypto.randomUUID(),
      device_id: f.deviceIds[i % 2],
      event: i % 4 < 2 ? 'DOWN' : 'UP',
      occurred_at: 1_000 + i,
    }));
    const res = await call('/api/agent/events', { token: f.token, body: { events } });
    expect(res.status).toBe(200);
    expect((await json<{ accepted: string[] }>(res)).accepted).toHaveLength(500);
  });

  it('does not alert when the site has no chat id', async () => {
    const f = await setupSite();
    await call(`/api/admin/sites/${f.siteId}`, {
      method: 'PATCH',
      cookie: f.cookie,
      body: { telegram_chat_id: null },
    });
    const tg = mockTelegram();
    await call('/api/agent/events', {
      token: f.token,
      body: {
        events: [
          { id: crypto.randomUUID(), device_id: f.deviceIds[0], event: 'DOWN', occurred_at: 5 },
        ],
      },
    });
    expect(tg.texts()).toEqual([]);
  });
});

describe('POST /api/agent/heartbeat', () => {
  it('updates device statuses, agent version and marks the site online', async () => {
    const f = await setupSite();
    const tg = mockTelegram();
    const res = await call('/api/agent/heartbeat', {
      token: f.token,
      body: {
        agent_version: '0.2.0',
        statuses: [
          { device_id: f.deviceIds[0], status: 'up', latency_ms: 3 },
          { device_id: f.deviceIds[1], status: 'down', latency_ms: null },
        ],
      },
    });
    expect(res.status).toBe(200);
    const body = await json<HeartbeatResponse>(res);
    expect(body.ok).toBe(true);

    const site = await env.DB.prepare(
      'SELECT site_status, last_heartbeat_at FROM sites WHERE id = ?',
    )
      .bind(f.siteId)
      .first<{ site_status: string; last_heartbeat_at: number }>();
    expect(site?.site_status).toBe('online');
    expect(site?.last_heartbeat_at).toBeGreaterThan(0);

    const { results } = await env.DB.prepare('SELECT id, status FROM devices WHERE site_id = ?')
      .bind(f.siteId)
      .all<{ id: string; status: string }>();
    expect(Object.fromEntries(results.map((r) => [r.id, r.status]))).toEqual({
      [f.deviceIds[0] as string]: 'up',
      [f.deviceIds[1] as string]: 'down',
    });
    const agent = await env.DB.prepare('SELECT version FROM agents WHERE id = ?')
      .bind(f.agentId)
      .first<{ version: string }>();
    expect(agent?.version).toBe('0.2.0');
    // unknown -> online is not an alert
    expect(tg.texts()).toEqual([]);
  });

  it('sends SITE ONLINE when an offline site heartbeats', async () => {
    const f = await setupSite();
    await env.DB.prepare("UPDATE sites SET site_status = 'offline' WHERE id = ?")
      .bind(f.siteId)
      .run();
    const tg = mockTelegram();
    await call('/api/agent/heartbeat', {
      token: f.token,
      body: { agent_version: '1', statuses: [] },
    });
    await call('/api/agent/heartbeat', {
      token: f.token,
      body: { agent_version: '1', statuses: [] },
    });
    expect(tg.texts()).toEqual([siteOnlineMessage('Test Site')]);
    const ev = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM events WHERE event = 'SITE_ONLINE'",
    ).first<{ n: number }>();
    expect(ev?.n).toBe(1);
  });
});
