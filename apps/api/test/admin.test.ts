import { env } from 'cloudflare:test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Device, EventsResponse, OverviewResponse, Site } from '@netwatch/shared';
import { call, json, login, mockTelegram, setupSite } from './helpers';

afterEach(() => vi.restoreAllMocks());

const version = async (siteId: string) =>
  (
    await env.DB.prepare('SELECT config_version AS v FROM sites WHERE id = ?')
      .bind(siteId)
      .first<{ v: number }>()
  )?.v;

describe('admin auth', () => {
  it('protects admin routes', async () => {
    expect((await call('/api/admin/sites')).status).toBe(401);
    expect((await call('/api/admin/sites', { cookie: 'nw_session=garbage' })).status).toBe(401);
  });
});

describe('sites', () => {
  it('creates, reads, updates (bumping config_version), rotates key and deletes', async () => {
    const cookie = await login();
    const created = await call('/api/admin/sites', { cookie, body: { name: 'HQ' } });
    expect(created.status).toBe(201);
    const site = await json<Site>(created);
    expect(site).toMatchObject({
      name: 'HQ',
      ping_interval_sec: 30,
      ping_timeout_ms: 1000,
      fail_threshold: 3,
      config_version: 1,
      site_status: 'unknown',
    });
    expect(site.install_key).toMatch(/^[A-Z2-9]{4}(-[A-Z2-9]{4}){3}$/);

    const list = await json<Site[]>(await call('/api/admin/sites', { cookie }));
    expect(list.map((s) => s.id)).toEqual([site.id]);

    const patched = await json<Site>(
      await call(`/api/admin/sites/${site.id}`, {
        method: 'PATCH',
        cookie,
        body: { ping_interval_sec: 60, telegram_chat_id: '12345' },
      }),
    );
    expect(patched).toMatchObject({
      ping_interval_sec: 60,
      telegram_chat_id: '12345',
      config_version: 2,
    });

    const invalid = await call(`/api/admin/sites/${site.id}`, {
      method: 'PATCH',
      cookie,
      body: { ping_interval_sec: 1 },
    });
    expect(invalid.status).toBe(400);

    const rotated = await json<Site>(
      await call(`/api/admin/sites/${site.id}/rotate-key`, { method: 'POST', cookie }),
    );
    expect(rotated.install_key).not.toBe(site.install_key);

    expect((await call(`/api/admin/sites/${site.id}`, { method: 'DELETE', cookie })).status).toBe(
      204,
    );
    expect((await call(`/api/admin/sites/${site.id}`, { cookie })).status).toBe(404);
  });

  it('old install key stops working after rotation', async () => {
    const f = await setupSite();
    await call(`/api/admin/sites/${f.siteId}/rotate-key`, { method: 'POST', cookie: f.cookie });
    const res = await call('/api/agent/register', {
      body: { install_key: f.installKey, hostname: 'x', version: '1' },
    });
    expect(res.status).toBe(401);
  });
});

describe('devices', () => {
  it('deletes several devices at once, with one config bump', async () => {
    const f = await setupSite(); // v3, 2 devices
    const del = (siteId: string, ids: string[], cookie = f.cookie) =>
      call(`/api/admin/sites/${siteId}/devices/delete`, { cookie, body: { device_ids: ids } });
    const list = async (siteId: string) =>
      json<Device[]>(await call(`/api/admin/sites/${siteId}/devices`, { cookie: f.cookie }));

    // A device of another site in the same company is skipped, not deleted.
    const site2 = await json<Site>(
      await call('/api/admin/sites', {
        cookie: f.cookie,
        body: { name: 'Second', add_default_devices: false },
      }),
    );
    const d2 = await json<Device>(
      await call(`/api/admin/sites/${site2.id}/devices`, {
        cookie: f.cookie,
        body: { name: 'Cam', ip: '10.9.9.9', type: 'Other' },
      }),
    );
    expect(await json(await del(f.siteId, [...f.deviceIds, d2.id]))).toEqual({ deleted: 2 });
    expect(await version(f.siteId)).toBe(4);
    expect(await list(f.siteId)).toEqual([]);
    expect(await list(site2.id)).toHaveLength(1);

    // Nothing left: no bump. Another company: 404. Empty list: 400.
    expect(await json(await del(f.siteId, f.deviceIds))).toEqual({ deleted: 0 });
    expect(await version(f.siteId)).toBe(4);
    const stranger = await login('stranger@example.com', 'Stranger');
    expect((await del(site2.id, [d2.id], stranger)).status).toBe(404);
    expect((await del(f.siteId, [])).status).toBe(400);
  });

  it('CRUD bumps config_version every time and enforces unique IPs per site', async () => {
    const f = await setupSite(); // site v1 + 2 device creates = v3
    expect(await version(f.siteId)).toBe(3);
    const base = `/api/admin/sites/${f.siteId}/devices`;

    const dup = await call(base, {
      cookie: f.cookie,
      body: { name: 'Dup', ip: '10.0.0.1', type: 'Access point' },
    });
    expect(dup.status).toBe(409);
    expect(await version(f.siteId)).toBe(3);

    const badIp = await call(base, {
      cookie: f.cookie,
      body: { name: 'X', ip: '999.1.1.1', type: 'Access point' },
    });
    expect(badIp.status).toBe(400);

    const list = await json<Device[]>(await call(base, { cookie: f.cookie }));
    expect(list).toHaveLength(2);
    expect(list[0]?.enabled).toBe(true);

    const patched = await json<Device>(
      await call(`${base}/${f.deviceIds[0]}`, {
        method: 'PATCH',
        cookie: f.cookie,
        body: { name: 'Edge router', enabled: false },
      }),
    );
    expect(patched).toMatchObject({ name: 'Edge router', enabled: false });
    expect(await version(f.siteId)).toBe(4);

    const missing = await call(`${base}/${crypto.randomUUID()}`, {
      method: 'PATCH',
      cookie: f.cookie,
      body: { name: 'x' },
    });
    expect(missing.status).toBe(404);
    expect(await version(f.siteId)).toBe(4);

    expect(
      (await call(`${base}/${f.deviceIds[1]}`, { method: 'DELETE', cookie: f.cookie })).status,
    ).toBe(204);
    expect(await version(f.siteId)).toBe(5);
    expect(
      (await call(`${base}/${f.deviceIds[1]}`, { method: 'DELETE', cookie: f.cookie })).status,
    ).toBe(404);
    expect(await version(f.siteId)).toBe(5);
  });
});

describe('telegram-test', () => {
  it('sends a test message to the site chat', async () => {
    const f = await setupSite();
    const tg = mockTelegram();
    const res = await call(`/api/admin/sites/${f.siteId}/telegram-test`, {
      method: 'POST',
      cookie: f.cookie,
    });
    expect(res.status).toBe(200);
    expect(tg.texts()[0]).toContain('OnePing test message');
    const body = JSON.parse(String((tg.spy.mock.calls[0]?.[1] as RequestInit).body)) as {
      chat_id: string;
    };
    expect(body.chat_id).toBe('-1001234567890');
  });

  it('reports Telegram errors', async () => {
    const f = await setupSite();
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ ok: false, description: 'chat not found' }), { status: 400 }),
    );
    const res = await call(`/api/admin/sites/${f.siteId}/telegram-test`, {
      method: 'POST',
      cookie: f.cookie,
    });
    expect(res.status).toBe(502);
    expect(await json<{ error: string }>(res)).toEqual({ error: 'Telegram error: chat not found' });
  });
});

describe('overview and events', () => {
  it('summarises device counts and pages/filters the event log', async () => {
    const f = await setupSite();
    mockTelegram();
    await call('/api/agent/heartbeat', {
      token: f.token,
      body: {
        agent_version: '1',
        statuses: [
          { device_id: f.deviceIds[0], status: 'up', latency_ms: 2 },
          { device_id: f.deviceIds[1], status: 'down' },
        ],
      },
    });
    const ov = await json<OverviewResponse>(
      await call('/api/admin/overview', { cookie: f.cookie }),
    );
    expect(ov.sites[0]).toMatchObject({
      id: f.siteId,
      site_status: 'online',
      devices_total: 2,
      devices_up: 1,
      devices_down: 1,
      devices_unknown: 0,
    });

    const events = Array.from({ length: 5 }, (_, i) => ({
      id: crypto.randomUUID(),
      device_id: f.deviceIds[i % 2],
      event: i % 2 ? 'UP' : 'DOWN',
      occurred_at: 1_000 * (i + 1),
    }));
    await call('/api/agent/events', { token: f.token, body: { events } });

    const page1 = await json<EventsResponse>(
      await call(`/api/admin/events?site_id=${f.siteId}&page_size=2`, { cookie: f.cookie }),
    );
    expect(page1.total).toBe(5);
    expect(page1.items.map((e) => e.occurred_at)).toEqual([5000, 4000]);
    expect(page1.items[0]).toMatchObject({
      site_name: 'Test Site',
      device_name: 'Router',
      device_ip: '10.0.0.1',
    });

    const page3 = await json<EventsResponse>(
      await call(`/api/admin/events?site_id=${f.siteId}&page_size=2&page=3`, { cookie: f.cookie }),
    );
    expect(page3.items).toHaveLength(1);

    const filtered = await json<EventsResponse>(
      await call(`/api/admin/events?device_id=${f.deviceIds[0]}&event=DOWN&from=2000&to=5000`, {
        cookie: f.cookie,
      }),
    );
    expect(filtered.items.map((e) => e.occurred_at)).toEqual([5000, 3000]);

    const bad = await call('/api/admin/events?event=NOPE', { cookie: f.cookie });
    expect(bad.status).toBe(400);
  });
});

describe('site location', () => {
  it('saves, moves and clears the map pin', async () => {
    const cookie = await login();
    const created = await json<Site>(
      await call('/api/admin/sites', {
        cookie,
        body: { name: 'Mapped', latitude: 11.5564, longitude: 104.9282 },
      }),
    );
    expect([created.latitude, created.longitude]).toEqual([11.5564, 104.9282]);

    const moved = await json<Site>(
      await call(`/api/admin/sites/${created.id}`, {
        method: 'PATCH',
        cookie,
        body: { latitude: 13.3633, longitude: 103.8564 },
      }),
    );
    expect([moved.latitude, moved.longitude]).toEqual([13.3633, 103.8564]);

    const overview = await json<OverviewResponse>(await call('/api/admin/overview', { cookie }));
    expect(overview.sites[0]).toMatchObject({ latitude: 13.3633, longitude: 103.8564 });

    const cleared = await json<Site>(
      await call(`/api/admin/sites/${created.id}`, {
        method: 'PATCH',
        cookie,
        body: { latitude: null, longitude: null },
      }),
    );
    expect([cleared.latitude, cleared.longitude]).toEqual([null, null]);
  });

  it('rejects half a location and out-of-range values', async () => {
    const cookie = await login();
    const half = await call('/api/admin/sites', { cookie, body: { name: 'X', latitude: 11.5 } });
    expect(half.status).toBe(400);
    const range = await call('/api/admin/sites', {
      cookie,
      body: { name: 'X', latitude: 95, longitude: 104 },
    });
    expect(range.status).toBe(400);
    const site = await json<Site>(await call('/api/admin/sites', { cookie, body: { name: 'Y' } }));
    expect([site.latitude, site.longitude]).toEqual([null, null]);
    const patchHalf = await call(`/api/admin/sites/${site.id}`, {
      method: 'PATCH',
      cookie,
      body: { longitude: 104 },
    });
    expect(patchHalf.status).toBe(400);
  });
});
