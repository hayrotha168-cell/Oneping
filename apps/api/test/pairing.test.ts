import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import type { PairResponse, PairingInfo } from '@netwatch/shared';
import { call, json, login, setupSite } from './helpers';

const board = (secret = 'a'.repeat(64)) => ({
  secret,
  hostname: 'oneping-esp32-18c7',
  version: '0.1.11-esp32',
  local_ip: '192.168.1.50',
});
const poll = async (secret?: string) =>
  json<PairResponse>(await call('/api/agent/pair', { body: board(secret) }));

async function newCode(secret?: string) {
  const r = await poll(secret);
  if (r.status !== 'pending') throw new Error('expected pending');
  return r;
}
const claim = (code: string, site_id: string, cookie?: string) =>
  call(`/api/admin/pairings/${code}`, { cookie, body: { site_id } });

describe('connect a board by QR code', () => {
  it('links the board to the chosen site and gives it a working token', async () => {
    const f = await setupSite();
    const { code, url } = await newCode();
    expect(url).toMatch(/^https?:\/\/[^/]+\/pair\/[A-Z2-9]{8}$/);
    expect((await newCode()).code).toBe(code); // same board, same code

    expect(code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    // Typed by hand: any case, dash or not.
    const typed = code.toLowerCase().replace('-', ' ');
    const info = await json<PairingInfo>(
      await call(`/api/admin/pairings/${encodeURIComponent(typed)}`, { cookie: f.cookie }),
    );
    expect(info).toMatchObject({ hostname: 'oneping-esp32-18c7', local_ip: '192.168.1.50' });

    expect((await claim(code, f.siteId, f.cookie)).status).toBe(200);
    const linked = await poll();
    if (linked.status !== 'linked') throw new Error('expected linked');
    expect(linked.site_id).toBe(f.siteId);
    const config = (token: string) => call('/api/agent/config', { token });
    expect((await config(linked.agent_token)).status).toBe(200);

    // The board missed the answer and asks again: a new token, the old one stops, one agent.
    const again = await poll();
    if (again.status !== 'linked') throw new Error('expected linked');
    expect((await config(again.agent_token)).status).toBe(200);
    expect((await config(linked.agent_token)).status).toBe(401);
    const n = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM agents WHERE version LIKE '%esp32'",
    ).first<{ n: number }>();
    expect(n?.n).toBe(1);

    // Used once.
    expect((await claim(code, f.siteId, f.cookie)).status).toBe(410);
  });

  it('needs a login and a site of the same company', async () => {
    const f = await setupSite();
    const { code } = await newCode();
    expect((await claim(code, f.siteId)).status).toBe(401);
    expect((await call(`/api/admin/pairings/${code}`)).status).toBe(401);
    const other = await login('other@example.com', 'Other');
    expect((await claim(code, f.siteId, other)).status).toBe(404);
    expect((await poll()).status).toBe('pending');
  });

  it('does not give the token to another secret, and expires', async () => {
    const f = await setupSite();
    const { code } = await newCode();
    await claim(code, f.siteId, f.cookie);
    expect((await poll('b'.repeat(64))).status).toBe('pending');

    await env.DB.prepare('UPDATE pairings SET expires_at = 1').run();
    expect((await claim(code, f.siteId, f.cookie)).status).toBe(410);
    expect((await newCode()).code).not.toBe(code);
  });

  it('refuses a weak secret and too many open codes', async () => {
    expect((await call('/api/agent/pair', { body: board('abc') })).status).toBe(400);
    for (let i = 0; i < 20; i++) await poll(i.toString(16).padStart(64, '0'));
    expect((await call('/api/agent/pair', { body: board('f'.repeat(64)) })).status).toBe(429);
  });
});
