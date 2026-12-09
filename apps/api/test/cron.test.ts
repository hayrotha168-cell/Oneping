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

  it('ignores sites that never sent a heartbeat', async () => {
    await setupSite();
    const tg = mockTelegram();
    await runCron(Date.now() + 3_600_000);
    expect(tg.texts()).toEqual([]);
  });
});
