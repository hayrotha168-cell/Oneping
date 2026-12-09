import { afterEach, describe, expect, it, vi } from 'vitest';
import { call, json, setupSite } from './helpers';

afterEach(() => vi.restoreAllMocks());

describe('device addresses', () => {
  it('accepts IP addresses and domain names, lower-casing names', async () => {
    const f = await setupSite();
    const cases: [string, string][] = [
      ['google.com', 'google.com'],
      ['  Mail.Example.COM ', 'mail.example.com'],
      ['nvr01', 'nvr01'],
      ['a.b-c.example.org.', 'a.b-c.example.org.'],
      ['192.168.1.20', '192.168.1.20'],
      ['2001:db8::1', '2001:db8::1'],
    ];
    for (const [ip, stored] of cases) {
      const res = await call(`/api/admin/sites/${f.siteId}/devices`, {
        cookie: f.cookie,
        body: { name: ip.trim(), ip, type: 'other' },
      });
      expect(res.status, ip).toBe(201);
      expect((await json<{ ip: string }>(res)).ip).toBe(stored);
    }
    // The agent's config carries the name as-is; the agent resolves it.
    const cfg = await json<{ devices: { ip: string }[] }>(
      await call('/api/agent/config', { token: f.token }),
    );
    expect(cfg.devices.map((d) => d.ip)).toContain('google.com');
  });

  it('rejects URLs, ports, spaces and malformed names', async () => {
    const f = await setupSite();
    for (const ip of [
      'http://google.com',
      'google.com/path',
      '10.0.0.1:80',
      'goo gle.com',
      '-bad.com',
      'bad-.com',
      'x..com',
      '999.1.1.1',
      '10.0.0',
      '12345',
      '',
      `${'a'.repeat(64)}.com`,
    ]) {
      const res = await call(`/api/admin/sites/${f.siteId}/devices`, {
        cookie: f.cookie,
        body: { name: 'x', ip, type: 'other' },
      });
      expect(res.status, ip).toBe(400);
    }
  });
});
