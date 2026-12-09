import { siteOfflineMessage, siteOnlineMessage } from '../src/lib/telegram';
import {
  createExecutionContext,
  createScheduledController,
  env,
  waitOnExecutionContext,
} from 'cloudflare:test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import worker from '../src/index';
import { call, mockTelegram, setupSite } from './helpers';

afterEach(() => vi.restoreAllMocks());

async function runCron(at: number) {
  const ctx = createExecutionContext();
  await worker.scheduled(
    createScheduledController({ scheduledTime: at, cron: '* * * * *' }),
    env,
    ctx,
  );
  await waitOnExecutionContext(ctx);
}

describe('scheduled() offline detection', () => {
  it('alerts SITE OFFLINE once after 3 min without heartbeat, then ONLINE on return', async () => {
    const f = await setupSite();
    const tg = mockTelegram();
    await call('/api/agent/heartbeat', {
      token: f.token,
      body: { agent_version: '1', statuses: [] },
    });
    const hb = await env.DB.prepare('SELECT last_heartbeat_at AS t FROM sites WHERE id = ?')
      .bind(f.siteId)
      .first<{ t: number }>();
    const t = hb?.t ?? 0;

    await runCron(t + 2 * 60_000); // 2 min: still online
    expect(tg.texts()).toEqual([]);

    await runCron(t + 3 * 60_000 + 1);
    await runCron(t + 4 * 60_000); // second run must not re-alert
    expect(tg.texts()).toEqual([siteOfflineMessage('Test Site')]);
    const site = await env.DB.prepare('SELECT site_status FROM sites WHERE id = ?')
      .bind(f.siteId)
      .first<{ site_status: string }>();
    expect(site?.site_status).toBe('offline');

    await call('/api/agent/heartbeat', {
      token: f.token,
      body: { agent_version: '1', statuses: [] },
    });
    expect(tg.texts()).toHaveLength(2);
    expect(tg.texts()[1]).toBe(siteOnlineMessage('Test Site'));

    const { results } = await env.DB.prepare(
      'SELECT event FROM events WHERE site_id = ? AND device_id IS NULL ORDER BY rowid',
    )
      .bind(f.siteId)
      .all<{ event: string }>();
    expect(results.map((r) => r.event)).toEqual(['SITE_OFFLINE', 'SITE_ONLINE']);
  });

  it('sends no offline/online message when the site turned the alert off', async () => {
    const f = await setupSite();
    const tg = mockTelegram();
    const patch = await call(`/api/admin/sites/${f.siteId}`, {
      method: 'PATCH',
      cookie: f.cookie,
      body: { offline_alert: false },
    });
    expect(patch.status).toBe(200);
    expect(((await patch.json()) as { offline_alert: boolean }).offline_alert).toBe(false);
    await call('/api/agent/heartbeat', {
      token: f.token,
      body: { agent_version: '1', statuses: [] },
    });
    const hb = await env.DB.prepare('SELECT last_heartbeat_at AS t FROM sites WHERE id = ?')
      .bind(f.siteId)
      .first<{ t: number }>();
    await runCron((hb?.t ?? 0) + 3 * 60_000 + 1);
    const site = await env.DB.prepare('SELECT site_status FROM sites WHERE id = ?')
      .bind(f.siteId)
      .first<{ site_status: string }>();
    expect(site?.site_status).toBe('offline');
    await call('/api/agent/heartbeat', {
      token: f.token,
      body: { agent_version: '1', statuses: [] },
    });
    expect(tg.texts()).toEqual([]);
    const { results } = await env.DB.prepare(
      'SELECT event FROM events WHERE site_id = ? AND device_id IS NULL ORDER BY rowid',
    )
      .bind(f.siteId)
      .all<{ event: string }>();
    expect(results.map((r) => r.event)).toEqual(['SITE_OFFLINE', 'SITE_ONLINE']);
  });

  it('holds the offline alert while the agent installs an update', async () => {
    const f = await setupSite();
    const tg = mockTelegram();
    await call('/api/agent/heartbeat', {
      token: f.token,
      body: { agent_version: '0.1.5', statuses: [] },
    });
    const res = await call('/api/agent/updating', { method: 'POST', token: f.token });
    expect(res.status).toBe(204);
    const row = await env.DB.prepare(
      'SELECT last_heartbeat_at AS t, agent_updating_until AS u FROM sites WHERE id = ?',
    )
      .bind(f.siteId)
      .first<{ t: number; u: number }>();
    const t = row?.t ?? 0;
    const until = row?.u ?? 0;
    expect(until - t).toBeGreaterThanOrEqual(10 * 60_000);

    await runCron(t + 5 * 60_000); // restarting: no alert
    expect(tg.texts()).toEqual([]);

    // Back on the new version within the window: nothing was ever sent.
    await call('/api/agent/heartbeat', {
      token: f.token,
      body: { agent_version: '0.1.6', statuses: [] },
    });
    expect(tg.texts()).toEqual([]);
  });

  it('alerts offline once the update window passes without the agent coming back', async () => {
    const f = await setupSite();
    const tg = mockTelegram();
    await call('/api/agent/heartbeat', {
      token: f.token,
      body: { agent_version: '0.1.5', statuses: [] },
    });
    await call('/api/agent/updating', { method: 'POST', token: f.token });
    const row = await env.DB.prepare('SELECT agent_updating_until AS u FROM sites WHERE id = ?')
      .bind(f.siteId)
      .first<{ u: number }>();
    const until = row?.u ?? 0;
    await runCron(until - 1);
    expect(tg.texts()).toEqual([]);
    await runCron(until + 1);
    expect(tg.texts()).toEqual([siteOfflineMessage('Test Site')]);
  });

  it('ignores sites that never sent a heartbeat', async () => {
    await setupSite();
    const tg = mockTelegram();
    await runCron(Date.now() + 3_600_000);
    expect(tg.texts()).toEqual([]);
  });
});
