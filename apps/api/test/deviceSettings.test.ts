import { env } from 'cloudflare:test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ADMIN_EMAIL, call, json, login, setupSite } from './helpers';

afterEach(() => vi.restoreAllMocks());

interface TypeInfo {
  name: string;
  device_count: number;
}
interface DefaultDevice {
  name: string;
  ip: string;
  type: string;
}

const configVersion = async (siteId: string) =>
  (
    await env.DB.prepare('SELECT config_version AS v FROM sites WHERE id = ?')
      .bind(siteId)
      .first<{ v: number }>()
  )?.v;

describe('device types and default devices', () => {
  it('a new company starts with the default types and devices; new sites copy them', async () => {
    const cookie = await login();
    const types = await json<TypeInfo[]>(await call('/api/admin/device-types', { cookie }));
    expect(types.map((t) => t.name)).toEqual([
      'Router',
      'Switch',
      'Access point',
      'NVR',
      'Camera',
      'Server',
      'Domain name',
      'Other',
    ]);
    const defaults = await json<DefaultDevice[]>(
      await call('/api/admin/default-devices', { cookie }),
    );
    expect(defaults.map((d) => [d.name, d.ip, d.type])).toEqual([
      ['Gateway', 'gateway', 'Router'],
      ['Google', 'www.google.com', 'Domain name'],
      ['Cloudflare', 'www.cloudflare.com', 'Domain name'],
      ['TC', 'www.tc.com.kh', 'Domain name'],
      ['Facebook', 'www.facebook.com', 'Domain name'],
    ]);

    const site = await json<{ id: string }>(
      await call('/api/admin/sites', { cookie, body: { name: 'With defaults' } }),
    );
    const devices = await json<DefaultDevice[]>(
      await call(`/api/admin/sites/${site.id}/devices`, { cookie }),
    );
    expect(devices.map((d) => d.ip).sort()).toEqual([
      'gateway',
      'www.cloudflare.com',
      'www.facebook.com',
      'www.google.com',
      'www.tc.com.kh',
    ]);

    const bare = await json<{ id: string }>(
      await call('/api/admin/sites', {
        cookie,
        body: { name: 'Bare', add_default_devices: false },
      }),
    );
    expect(
      await json<unknown[]>(await call(`/api/admin/sites/${bare.id}/devices`, { cookie })),
    ).toEqual([]);
  });

  it('owners add, rename and remove types; renames reach devices and agents', async () => {
    const f = await setupSite();
    const add = await call('/api/admin/device-types', { cookie: f.cookie, body: { name: 'UPS' } });
    expect(add.status).toBe(201);
    expect((await json<TypeInfo[]>(add)).at(-1)).toEqual({ name: 'UPS', device_count: 0 });
    expect(
      (await call('/api/admin/device-types', { cookie: f.cookie, body: { name: 'ups' } })).status,
    ).toBe(409);

    // Device types are matched case-insensitively and stored in the company's spelling.
    const dev = await call(`/api/admin/sites/${f.siteId}/devices`, {
      cookie: f.cookie,
      body: { name: 'Battery', ip: '10.0.0.50', type: 'ups' },
    });
    expect((await json<{ type: string }>(dev)).type).toBe('UPS');
    const unknown = await call(`/api/admin/sites/${f.siteId}/devices`, {
      cookie: f.cookie,
      body: { name: 'X', ip: '10.0.0.51', type: 'Toaster' },
    });
    expect(unknown.status).toBe(400);

    const before = await configVersion(f.siteId);
    const ren = await call('/api/admin/device-types/UPS', {
      method: 'PATCH',
      cookie: f.cookie,
      body: { name: 'Power supply' },
    });
    expect(ren.status).toBe(200);
    expect(await configVersion(f.siteId)).toBe((before ?? 0) + 1);
    const cfg = await json<{ devices: { name: string; type: string }[] }>(
      await call('/api/agent/config', { token: f.token }),
    );
    expect(cfg.devices.find((d) => d.name === 'Battery')?.type).toBe('Power supply');

    // In use: cannot be removed.
    const blocked = await call('/api/admin/device-types/Power%20supply', {
      method: 'DELETE',
      cookie: f.cookie,
    });
    expect(blocked.status).toBe(409);
    expect((await json<{ error: string }>(blocked)).error).toContain('used by 1 device');

    const tv = await call('/api/admin/device-types', { cookie: f.cookie, body: { name: 'TV' } });
    expect(tv.status).toBe(201);
    expect(
      (await call('/api/admin/device-types/TV', { method: 'DELETE', cookie: f.cookie })).status,
    ).toBe(204);
  });

  it('owners replace the default device list; members can only read', async () => {
    const cookie = await login();
    const put = await call('/api/admin/default-devices', {
      method: 'PUT',
      cookie,
      body: {
        devices: [
          { name: 'Gateway', ip: 'gateway', type: 'router' },
          { name: 'Google DNS', ip: '8.8.8.8', type: 'Server' },
        ],
      },
    });
    expect(put.status).toBe(200);
    expect((await json<DefaultDevice[]>(put)).map((d) => [d.name, d.type])).toEqual([
      ['Gateway', 'Router'],
      ['Google DNS', 'Server'],
    ]);
    for (const devices of [
      [{ name: 'X', ip: 'x.com', type: 'Nope' }],
      [
        { name: 'A', ip: '1.1.1.1', type: 'Server' },
        { name: 'B', ip: '1.1.1.1', type: 'Server' },
      ],
    ]) {
      const bad = await call('/api/admin/default-devices', {
        method: 'PUT',
        cookie,
        body: { devices },
      });
      expect(bad.status).toBe(400);
    }

    await env.DB.prepare("UPDATE users SET role = 'member' WHERE email = ?")
      .bind(ADMIN_EMAIL)
      .run();
    expect((await call('/api/admin/default-devices', { cookie })).status).toBe(200);
    expect(
      (await call('/api/admin/default-devices', { method: 'PUT', cookie, body: { devices: [] } }))
        .status,
    ).toBe(403);
    expect(
      (await call('/api/admin/device-types', { cookie, body: { name: 'Printer' } })).status,
    ).toBe(403);
  });
});
