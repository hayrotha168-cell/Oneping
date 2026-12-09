import { env } from 'cloudflare:test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseScanRange } from '@netwatch/shared';
import type { HeartbeatResponse, Scan } from '@netwatch/shared';
import { call, json, login, mockTelegram, setupSite } from './helpers';

afterEach(() => vi.restoreAllMocks());

const heartbeat = async (token: string) =>
  json<HeartbeatResponse>(
    await call('/api/agent/heartbeat', { token, body: { statuses: [], agent_version: '0.1.5' } }),
  );

describe('scan ranges', () => {
  it('reads CIDR blocks and dash ranges, private and at most 1024 addresses', () => {
    expect(parseScanRange('192.168.1.0/24')).toEqual({
      ok: true,
      first: 0xc0a80101,
      last: 0xc0a801fe,
      count: 254,
    });
    expect(parseScanRange('192.168.1.77/24')).toMatchObject({ ok: true, count: 254 });
    expect(parseScanRange('192.168.1.10-50')).toMatchObject({ ok: true, count: 41 });
    expect(parseScanRange('10.0.0.250-10.0.1.5')).toMatchObject({ ok: true, count: 12 });
    expect(parseScanRange('172.16.0.0/22')).toMatchObject({ ok: true, count: 1022 });
    expect(parseScanRange('10.1.2.3')).toMatchObject({ ok: true, count: 1 });
    expect(parseScanRange('10.0.0.0/21')).toMatchObject({ ok: false });
    expect(parseScanRange('8.8.8.0/24')).toMatchObject({ ok: false });
    expect(parseScanRange('172.32.0.0/24')).toMatchObject({ ok: false });
    expect(parseScanRange('192.168.1.50-10')).toMatchObject({ ok: false });
    expect(parseScanRange('192.168.1.300/24')).toMatchObject({ ok: false });
    expect(parseScanRange('google.com')).toMatchObject({ ok: false });
  });
});

describe('network scans', () => {
  it('runs a scan through the agent and marks devices already added', async () => {
    const { cookie, siteId, token, deviceIds } = await setupSite();
    mockTelegram();
    const path = `/api/admin/sites/${siteId}/scans`;

    expect((await call(`${path}/latest`, { cookie })).status).toBe(204);
    const started = await call(path, { cookie, body: {} });
    expect(started.status).toBe(201);
    const scan = await json<Scan>(started);
    expect(scan).toMatchObject({ status: 'pending', range: null, hosts: [] });
    expect((await call(path, { cookie, body: { range: '10.0.0.0/24' } })).status).toBe(409);

    expect((await heartbeat(token)).scan).toEqual({ id: scan.id, range: null });
    const report = (body: unknown) => call(`/api/agent/scans/${scan.id}`, { token, body });
    expect((await report({ status: 'running', network: '10.0.0.0/24' })).status).toBe(200);
    expect((await heartbeat(token)).scan).toBeNull();

    const done = await report({
      status: 'done',
      network: '10.0.0.0/24',
      hosts: [
        {
          ip: '10.0.0.1',
          name: null,
          mac: 'aa:bb:cc:00:00:01',
          latency_ms: 1,
          ports: [53, 80],
          is_gateway: true,
        },
        {
          ip: '10.0.0.30',
          name: 'cam-lobby',
          mac: null,
          latency_ms: null,
          ports: [80, 554, 8000],
          is_gateway: false,
        },
        {
          ip: '10.0.0.40',
          name: 'office-pc',
          mac: null,
          latency_ms: 3,
          ports: [445, 3389],
          is_gateway: false,
        },
      ],
    });
    expect(done.status).toBe(200);
    // Once finished it cannot be reported again.
    expect((await report({ status: 'failed', error: 'late' })).status).toBe(409);

    const latest = await json<Scan>(await call(`${path}/latest`, { cookie }));
    expect(latest.status).toBe('done');
    expect(latest.network).toBe('10.0.0.0/24');
    expect(latest.hosts.map((h) => [h.ip, h.type_guess, h.device_id])).toEqual([
      ['10.0.0.1', 'Router', deviceIds[0]],
      ['10.0.0.30', 'Camera', null],
      ['10.0.0.40', 'Computer', null],
    ]);

    // Another company sees nothing.
    const other = await login('other@test.local', 'Other');
    expect((await call(`${path}/latest`, { cookie: other })).status).toBe(404);
  });

  it('rejects public or oversized ranges and bad agent reports', async () => {
    const { cookie, siteId, token } = await setupSite();
    const path = `/api/admin/sites/${siteId}/scans`;
    expect((await call(path, { cookie, body: { range: '8.8.8.0/24' } })).status).toBe(400);
    expect((await call(path, { cookie, body: { range: '10.0.0.0/16' } })).status).toBe(400);
    const scan = await json<Scan>(await call(path, { cookie, body: { range: '10.0.0.10-20' } }));
    expect(scan.range).toBe('10.0.0.10-20');
    const bad = await call(`/api/agent/scans/${scan.id}`, {
      token,
      body: { status: 'done', network: 'x', hosts: [{ ip: 'nope' }] },
    });
    expect(bad.status).toBe(400);
  });

  it('fails a scan the agent never picks up, so a new one can start', async () => {
    const { cookie, siteId, token } = await setupSite();
    const path = `/api/admin/sites/${siteId}/scans`;
    const scan = await json<Scan>(await call(path, { cookie, body: {} }));
    await env.DB.prepare('UPDATE scans SET requested_at = ? WHERE id = ?')
      .bind(Date.now() - 4 * 60 * 1000, scan.id)
      .run();
    expect((await heartbeat(token)).scan).toBeNull();
    const latest = await json<Scan>(await call(`${path}/latest`, { cookie }));
    expect(latest.status).toBe('failed');
    expect(latest.error).toContain('0.1.5');
    expect((await call(path, { cookie, body: {} })).status).toBe(201);
  });
});
