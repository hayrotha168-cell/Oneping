import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { canUpdateAgent, compareVersions } from '@netwatch/shared';
import type {
  AgentManifest,
  AgentUpdateResponse,
  AgentVersionsResponse,
  HeartbeatResponse,
} from '@netwatch/shared';
import { releases } from '../src/lib/releases';
import { call, json, login, mockTelegram, setupSite } from './helpers';

const MANIFEST: AgentManifest = {
  version: '0.2.0',
  api_url: 'https://app.test',
  built_at: Date.UTC(2026, 11, 9),
  notes: 'Faster pings',
  files: [
    {
      kind: 'exe',
      name: 'OnePing-Agent-Setup.exe',
      size: 2_000_000,
      sha256: 'ab'.repeat(32),
      signature: 'sig==',
    },
    { kind: 'msi', name: 'OnePing-Agent.msi', size: 3_000_000, sha256: 'cd'.repeat(32) },
  ],
};

let manifest: AgentManifest | null;
beforeEach(() => {
  manifest = MANIFEST;
  vi.spyOn(releases, 'latest').mockImplementation(async () => manifest);
});
afterEach(() => vi.restoreAllMocks());

describe('compareVersions', () => {
  it('compares numerically', () => {
    expect(compareVersions('0.1.10', '0.1.9')).toBe(1);
    expect(compareVersions('0.2', '0.2.0')).toBe(0);
    expect(compareVersions('0.1.2', '1.0.0')).toBe(-1);
    // Features are gated by the number, also for the ESP32 agent.
    expect(compareVersions('0.1.11-esp32', '0.1.11')).toBe(0);
    expect(canUpdateAgent('0.1.11', '0.2.0')).toBe(true);
    expect(canUpdateAgent('0.1.11-esp32', '0.2.0')).toBe(false);
  });
});

describe('agent version manager', () => {
  it('lists each site with its agent version and the latest release', async () => {
    const f = await setupSite();
    const body = await json<AgentVersionsResponse>(
      await call('/api/admin/agent-versions', { cookie: f.cookie }),
    );
    expect(body.latest).toEqual({
      version: '0.2.0',
      notes: 'Faster pings',
      built_at: MANIFEST.built_at,
      size: 2_000_000,
    });
    expect(body.sites).toEqual([
      expect.objectContaining({
        id: f.siteId,
        agent_version: '0.1.0',
        hostname: 'PC-01',
        update_to: null,
      }),
    ]);
  });

  it('offers the update to the agent only after an owner approves it', async () => {
    const f = await setupSite();
    const check = () => call('/api/agent/update?current=0.1.0', { token: f.token });
    expect((await check()).status).toBe(204);

    const ok = await call('/api/admin/agent-updates', {
      cookie: f.cookie,
      body: { site_ids: [f.siteId], version: '0.2.0' },
    });
    expect(await json(ok)).toEqual({ updated: 1 });

    const res = await check();
    expect(res.status).toBe(200);
    expect(await json<AgentUpdateResponse>(res)).toEqual({
      version: '0.2.0',
      url: `https://app.test/downloads/OnePing-Agent-Setup.exe?v=${'ab'.repeat(6)}`,
      signature: 'sig==',
      notes: 'Faster pings',
      pub_date: '2026-12-09T00:00:00.000Z',
      force: false,
    });

    // Already on that version, or a newer one: nothing to install.
    expect((await call('/api/agent/update?current=0.2.0', { token: f.token })).status).toBe(204);
    expect((await call('/api/agent/update?current=0.3.0', { token: f.token })).status).toBe(204);

    // A newer release replaces the approved one: wait for a new approval.
    manifest = { ...MANIFEST, version: '0.2.1' };
    expect((await check()).status).toBe(204);
  });

  it('forces an update: the heartbeat asks the agent to check now', async () => {
    const f = await setupSite();
    const beat = async (version: string) =>
      json<HeartbeatResponse>(
        await call('/api/agent/heartbeat', {
          token: f.token,
          body: { statuses: [], agent_version: version },
        }),
      );
    expect((await beat('0.1.5')).update_now).toBe(false);

    await call('/api/admin/agent-updates', {
      cookie: f.cookie,
      body: { site_ids: [f.siteId], version: '0.2.0', force: true },
    });
    const list = await json<AgentVersionsResponse>(
      await call('/api/admin/agent-versions', { cookie: f.cookie }),
    );
    expect(list.sites[0]).toMatchObject({ update_to: '0.2.0', update_force: true });
    expect((await beat('0.1.5')).update_now).toBe(true);
    const offer = await call('/api/agent/update?current=0.1.5', { token: f.token });
    expect(await json<AgentUpdateResponse>(offer)).toMatchObject({ version: '0.2.0', force: true });
    // The forced offer installs at once: the offline alert waits for the restart.
    const site = await env.DB.prepare('SELECT agent_updating_until AS u FROM sites WHERE id = ?')
      .bind(f.siteId)
      .first<{ u: number | null }>();
    expect(site?.u).toBeGreaterThan(Date.now());
    // Once on the new version there is nothing left to do.
    expect((await beat('0.2.0')).update_now).toBe(false);

    // Cancelling clears the force too; a plain approval is not forced.
    await call(`/api/admin/agent-updates/${f.siteId}`, { method: 'DELETE', cookie: f.cookie });
    await call('/api/admin/agent-updates', {
      cookie: f.cookie,
      body: { site_ids: [f.siteId], version: '0.2.0' },
    });
    expect((await beat('0.1.5')).update_now).toBe(false);
  });

  it('never offers the Windows installer to an ESP32 agent', async () => {
    const f = await setupSite();
    await call('/api/admin/agent-updates', {
      cookie: f.cookie,
      body: { site_ids: [f.siteId], version: '0.2.0', force: true },
    });
    const beat = await call('/api/agent/heartbeat', {
      token: f.token,
      body: {
        statuses: [],
        agent_version: '0.1.11-esp32',
        hostname: 'oneping-esp32-a1b2',
        local_ip: '192.168.1.30',
      },
    });
    expect((await json<HeartbeatResponse>(beat)).update_now).toBe(false);
    const offer = await call('/api/agent/update?current=0.1.11-esp32', { token: f.token });
    expect(offer.status).toBe(204);
    // A forced offer would also have held the offline alert.
    const site = await env.DB.prepare('SELECT agent_updating_until AS u FROM sites WHERE id = ?')
      .bind(f.siteId)
      .first<{ u: number | null }>();
    expect(site?.u).toBeNull();
  });

  it('shows the agent PC name, LAN IP and public IP from heartbeats', async () => {
    const f = await setupSite();
    const beat = (body: Record<string, unknown>) =>
      call('/api/agent/heartbeat', {
        token: f.token,
        headers: { 'CF-Connecting-IP': '203.0.113.7' },
        body: { statuses: [], agent_version: '0.1.7', ...body },
      });
    expect((await beat({ hostname: 'FRONT-PC', local_ip: '192.168.1.20' })).status).toBe(200);
    // An older agent sends neither: the last known values stay.
    expect((await beat({ agent_version: '0.1.6' })).status).toBe(200);
    expect((await beat({ local_ip: 'not-an-ip' })).status).toBe(400);
    const list = await json<AgentVersionsResponse>(
      await call('/api/admin/agent-versions', { cookie: f.cookie }),
    );
    expect(list.sites[0]).toMatchObject({
      hostname: 'FRONT-PC',
      local_ip: '192.168.1.20',
      public_ip: '203.0.113.7',
    });
  });

  it('disconnects the agent: token rejected, site awaiting agent, no offline alert', async () => {
    const f = await setupSite();
    const tg = mockTelegram();
    await call('/api/agent/heartbeat', {
      token: f.token,
      body: { agent_version: '0.1.8', statuses: [] },
    });
    const res = await call(`/api/admin/sites/${f.siteId}/agent/disconnect`, {
      method: 'POST',
      cookie: f.cookie,
    });
    expect(await json(res)).toEqual({ disconnected: 1 });

    const hb = await call('/api/agent/heartbeat', {
      token: f.token,
      body: { agent_version: '0.1.8', statuses: [] },
    });
    expect(hb.status).toBe(401);
    expect(await json(hb)).toEqual({ error: 'Agent disconnected' });
    const site = await env.DB.prepare(
      'SELECT site_status, last_heartbeat_at FROM sites WHERE id = ?',
    )
      .bind(f.siteId)
      .first<{ site_status: string; last_heartbeat_at: number | null }>();
    expect(site).toEqual({ site_status: 'unknown', last_heartbeat_at: null });
    const list = await json<AgentVersionsResponse>(
      await call('/api/admin/agent-versions', { cookie: f.cookie }),
    );
    expect(list.sites[0]?.agent_version).toBeNull();

    // A new registration with the install key works again.
    const reg = await call('/api/agent/register', {
      body: { install_key: f.installKey, hostname: 'NEW-PC', version: '0.1.8' },
    });
    expect(reg.status).toBe(201);
    // A wrong secret for a live agent is a plain 401 (the agent waits before resetting).
    const { agent_id } = await json<{ agent_id: string }>(reg);
    const wrong = await call('/api/agent/heartbeat', {
      token: agent_id + '.wrong',
      body: { agent_version: '0.1.8', statuses: [] },
    });
    expect(wrong.status).toBe(401);
    expect(await json(wrong)).toEqual({ error: 'Unauthorized' });
    expect(tg.texts()).toEqual([]);

    // Another company's site: 404.
    const stranger = await login('stranger@example.com', 'Stranger');
    const other = await call(`/api/admin/sites/${f.siteId}/agent/disconnect`, {
      method: 'POST',
      cookie: stranger,
    });
    expect(other.status).toBe(404);
  });

  it('cancels an approval', async () => {
    const f = await setupSite();
    await call('/api/admin/agent-updates', {
      cookie: f.cookie,
      body: { site_ids: [f.siteId], version: '0.2.0' },
    });
    const del = await call(`/api/admin/agent-updates/${f.siteId}`, {
      method: 'DELETE',
      cookie: f.cookie,
    });
    expect(del.status).toBe(204);
    expect((await call('/api/agent/update?current=0.1.0', { token: f.token })).status).toBe(204);
  });

  it('rejects versions that are not the latest release, and other companies’ sites', async () => {
    const f = await setupSite();
    const stale = await call('/api/admin/agent-updates', {
      cookie: f.cookie,
      body: { site_ids: [f.siteId], version: '0.1.5' },
    });
    expect(stale.status).toBe(409);

    manifest = null;
    const none = await call('/api/admin/agent-updates', {
      cookie: f.cookie,
      body: { site_ids: [f.siteId], version: '0.2.0' },
    });
    expect(none.status).toBe(409);
    manifest = MANIFEST;

    const other = await login('other@test.local', 'Other Owner');
    const res = await call('/api/admin/agent-updates', {
      cookie: other,
      body: { site_ids: [f.siteId], version: '0.2.0' },
    });
    expect(await json(res)).toEqual({ updated: 0 });
    const del = await call(`/api/admin/agent-updates/${f.siteId}`, {
      method: 'DELETE',
      cookie: other,
    });
    expect(del.status).toBe(404);
  });

  it('needs an agent token for /api/agent/update', async () => {
    expect((await call('/api/agent/update?current=0.1.0')).status).toBe(401);
  });
});
