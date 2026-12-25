import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AgentUpdateResponse,
  AgentVersionsResponse,
  FirmwareManifest,
  HeartbeatResponse,
  Site,
} from '@netwatch/shared';
import { releases } from '../src/lib/releases';
import { call, json, login, setupSite } from './helpers';
import type { Fixture } from './helpers';

const beat = async (f: Fixture, version = '0.1.12') =>
  json<HeartbeatResponse>(
    await call('/api/agent/heartbeat', {
      token: f.token,
      body: { statuses: [], agent_version: version },
    }),
  );
const restart = (f: Fixture, cookie = f.cookie) =>
  call(`/api/admin/sites/${f.siteId}/agent/restart`, { method: 'POST', cookie });
const patch = (f: Fixture, body: unknown) =>
  call(`/api/admin/sites/${f.siteId}`, { method: 'PATCH', cookie: f.cookie, body });

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('restart from the dashboard', () => {
  it('tells the agent once', async () => {
    const f = await setupSite();
    expect((await beat(f)).restart).toBe(false);
    const res = await restart(f);
    expect(res.status).toBe(202);
    expect((await json<Site>(res)).agent_restart_at).toBeGreaterThan(0);
    expect((await beat(f)).restart).toBe(true);
    expect((await beat(f)).restart).toBe(false);
  });

  it('needs an online agent that can restart, of the same company', async () => {
    const f = await setupSite();
    expect((await restart(f)).status).toBe(409); // no heartbeat yet
    await beat(f, '0.1.11');
    expect((await restart(f)).status).toBe(409); // too old
    await beat(f, '0.1.12-esp32');
    expect((await restart(f, await login('x@example.com', 'X'))).status).toBe(404);
    expect((await restart(f)).status).toBe(202);
    expect((await beat(f, '0.1.12-esp32')).restart).toBe(true);
  });

  it('drops a request the agent did not pick up in time', async () => {
    const f = await setupSite();
    await beat(f);
    await restart(f);
    await env.DB.prepare('UPDATE sites SET agent_restart_at = ? WHERE id = ?')
      .bind(Date.now() - 11 * 60_000, f.siteId)
      .run();
    expect((await beat(f)).restart).toBe(false);
  });
});

describe('daily restart', () => {
  // 03:00 in Phnom Penh is 20:00 UTC the day before.
  const at = (iso: string) => vi.setSystemTime(new Date(iso));

  it('restarts once a day at the local time, not on the day it was set after it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    at('2026-12-24T20:05:00Z'); // 03:05: today's time has just passed
    const f = await setupSite(); // after the clock is set: its login must not be from the future
    expect((await patch(f, { auto_restart_time: '03:00' })).status).toBe(200);
    expect((await beat(f)).restart).toBe(false);

    at('2026-12-25T19:59:00Z');
    expect((await beat(f)).restart).toBe(false);
    at('2026-12-25T20:00:30Z');
    expect((await beat(f, '0.1.11')).restart).toBe(false); // cannot: not handed out
    expect((await beat(f)).restart).toBe(true);
    expect((await beat(f)).restart).toBe(false);

    // Offline at 03:00 and back an hour later: waits for the next day.
    at('2026-12-26T21:00:00Z');
    expect((await beat(f)).restart).toBe(false);
    at('2026-12-27T20:01:00Z');
    expect((await beat(f)).restart).toBe(true);

    await patch(f, { auto_restart_time: null });
    at('2026-12-28T20:01:00Z');
    expect((await beat(f)).restart).toBe(false);
  });

  it('rejects a bad time', async () => {
    const f = await setupSite();
    expect((await patch(f, { auto_restart_time: '3:00' })).status).toBe(400);
  });
});

describe('ESP32 firmware updates', () => {
  const FIRMWARE: FirmwareManifest = {
    version: '0.1.13-esp32',
    built_at: Date.UTC(2026, 11, 24),
    notes: 'Logo',
    files: [
      { board: 'esp32-p4-panel2', name: 'fw-p4.bin', size: 2_000_000, sha256: 'ab'.repeat(32) },
      { board: 'wt32-eth01', name: 'fw-wt32.bin', size: 1_200_000, sha256: 'cd'.repeat(32) },
    ],
  };
  beforeEach(() => {
    vi.spyOn(releases, 'firmware').mockImplementation(async () => FIRMWARE);
  });
  const approve = (f: Fixture) =>
    call('/api/admin/agent-updates', {
      cookie: f.cookie,
      body: { site_ids: [f.siteId], version: FIRMWARE.version },
    });
  const offer = (f: Fixture, current: string, board: string) =>
    call(`/api/agent/update?current=${current}&board=${board}`, { token: f.token });

  it('offers the image for the board once an owner approved it', async () => {
    const f = await setupSite();
    await beat(f, '0.1.12-esp32');
    expect((await offer(f, '0.1.12-esp32', 'esp32-p4-panel2')).status).toBe(204);
    expect(await json(await approve(f))).toEqual({ updated: 1 });

    const list = await json<AgentVersionsResponse>(
      await call('/api/admin/agent-versions', { cookie: f.cookie }),
    );
    expect(list.firmware).toMatchObject({ version: '0.1.13-esp32', size: 2_000_000 });
    expect(list.sites[0]).toMatchObject({ update_to: '0.1.13-esp32', update_force: true });

    expect((await beat(f, '0.1.12-esp32')).update_now).toBe(true);
    const res = await offer(f, '0.1.12-esp32', 'wt32-eth01');
    expect(await json<AgentUpdateResponse>(res)).toMatchObject({
      version: '0.1.13-esp32',
      url: `https://app.test/downloads/fw-wt32.bin?v=${'cd'.repeat(6)}`,
      size: 1_200_000,
      sha256: 'cd'.repeat(32),
    });
    // Another screen or chip never gets this image; the new version needs nothing.
    expect((await offer(f, '0.1.12-esp32', 'esp32-p4-panel0')).status).toBe(204);
    expect((await offer(f, '0.1.13-esp32', 'wt32-eth01')).status).toBe(204);
    expect((await beat(f, '0.1.13-esp32')).update_now).toBe(false);
  });

  it('is not for Windows agents, nor for boards that cannot update themselves', async () => {
    const f = await setupSite();
    await beat(f, '0.1.12');
    expect(await json(await approve(f))).toEqual({ updated: 0 });
    await beat(f, '0.1.11-esp32');
    await approve(f);
    expect((await beat(f, '0.1.11-esp32')).update_now).toBe(false);
  });
});
