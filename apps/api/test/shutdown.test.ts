import {
  createExecutionContext,
  createScheduledController,
  env,
  waitOnExecutionContext,
} from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HeartbeatResponse, Site } from '@netwatch/shared';
import worker from '../src/index';
import { siteOfflineMessage, siteOnlineMessage } from '../src/lib/telegram';
import { call, json, mockTelegram, setupSite } from './helpers';
import type { Fixture } from './helpers';

const MIN = 60_000;
// 23:00 in Phnom Penh is 16:00 UTC.
const DUE = Date.parse('2026-12-25T16:00:00Z');

const beat = async (f: Fixture, version = '0.1.13') =>
  json<HeartbeatResponse>(
    await call('/api/agent/heartbeat', {
      token: f.token,
      body: { statuses: [], agent_version: version },
    }),
  );
const patch = (f: Fixture, body: unknown) =>
  call(`/api/admin/sites/${f.siteId}`, { method: 'PATCH', cookie: f.cookie, body });
const announce = (f: Fixture) =>
  call('/api/agent/shutting-down', { method: 'POST', token: f.token });

async function runCron() {
  const ctx = createExecutionContext();
  await worker.scheduled(
    createScheduledController({ scheduledTime: Date.now(), cron: '* * * * *' }),
    env,
    ctx,
  );
  await waitOnExecutionContext(ctx);
}

let f: Fixture;
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: DUE - 60 * MIN });
  f = await setupSite();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('auto shutdown', () => {
  it('is off by default and validates the time', async () => {
    vi.setSystemTime(DUE + 1000);
    expect((await beat(f)).shutdown).toBe(false);
    expect((await patch(f, { auto_shutdown_time: '25:00' })).status).toBe(400);
    const res = await patch(f, { auto_shutdown_time: '23:00' });
    expect((await json<Site>(res)).auto_shutdown_time).toBe('23:00');
  });

  it('is handed out once a day', async () => {
    await patch(f, { auto_shutdown_time: '23:00' });
    vi.setSystemTime(DUE - 1000);
    expect((await beat(f)).shutdown).toBe(false);
    vi.setSystemTime(DUE + 1000);
    expect((await beat(f)).shutdown).toBe(true);
    vi.setSystemTime(DUE + MIN);
    expect((await beat(f)).shutdown).toBe(false); // cancelled on the PC, or turned on again
    vi.setSystemTime(DUE + 24 * 60 * MIN + 1000);
    expect((await beat(f)).shutdown).toBe(true);
  });

  it('skips a time missed by more than 5 minutes, or already past when it is set', async () => {
    await patch(f, { auto_shutdown_time: '23:00' });
    vi.setSystemTime(DUE + 5 * MIN);
    expect((await beat(f)).shutdown).toBe(false);
    await patch(f, { auto_shutdown_time: '23:04' });
    expect((await beat(f)).shutdown).toBe(false);
  });

  it('is never sent to ESP32 boards or older agents', async () => {
    await patch(f, { auto_shutdown_time: '23:00' });
    vi.setSystemTime(DUE + 1000);
    expect((await beat(f, '0.1.14-esp32')).shutdown).toBe(false);
    expect((await beat(f, '0.1.12')).shutdown).toBe(false);
    expect((await beat(f)).shutdown).toBe(true);
  });

  it('holds a restart due at the same time', async () => {
    await patch(f, { auto_shutdown_time: '23:00', auto_restart_time: '23:00' });
    vi.setSystemTime(DUE + 1000);
    const hb = await beat(f);
    expect([hb.shutdown, hb.restart]).toEqual([true, false]);
  });

  it('sends no offline or online message for a planned shutdown', async () => {
    const tg = mockTelegram();
    await beat(f);
    expect((await announce(f)).status).toBe(204);
    vi.setSystemTime(Date.now() + 4 * MIN);
    await runCron();
    const site = await env.DB.prepare('SELECT site_status FROM sites WHERE id = ?')
      .bind(f.siteId)
      .first<{ site_status: string }>();
    expect(site?.site_status).toBe('offline');
    await beat(f);
    expect(tg.texts()).toEqual([]);

    // The next outage is a real one again.
    vi.setSystemTime(Date.now() + 4 * MIN);
    await runCron();
    await beat(f);
    expect(tg.texts()).toEqual([siteOfflineMessage('Test Site'), siteOnlineMessage('Test Site')]);
  });

  it('alerts again when the PC did not go off after all', async () => {
    const tg = mockTelegram();
    await announce(f);
    vi.setSystemTime(Date.now() + 3 * MIN);
    await beat(f);
    vi.setSystemTime(Date.now() + 4 * MIN);
    await runCron();
    expect(tg.texts()).toEqual([siteOfflineMessage('Test Site')]);
  });

  it('needs an agent token to announce a shutdown', async () => {
    expect((await call('/api/agent/shutting-down', { method: 'POST' })).status).toBe(401);
  });
});
