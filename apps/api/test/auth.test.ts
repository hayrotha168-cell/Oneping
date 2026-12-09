import { env } from 'cloudflare:test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CreatedInvite, Me, Member, OverviewResponse, Site } from '@netwatch/shared';
import { telegramHash } from '../src/lib/oauth';
import { call, cookieFrom, json, login, setupSite } from './helpers';

afterEach(() => vi.restoreAllMocks());

const BOT_TOKEN = 'test-bot-token'; // matches vitest.config.ts

async function telegramQuery(fields: Record<string, string>, token = BOT_TOKEN) {
  const hash = await telegramHash(fields, token);
  return new URLSearchParams({ ...fields, hash }).toString();
}

const location = (res: Response) => res.headers.get('location') ?? '';

describe('sign-up and company scoping', () => {
  it('a first sign-in creates a company with the user as owner', async () => {
    const cookie = await login('ana@example.com', 'Ana');
    const me = await json<Me>(await call('/api/admin/me', { cookie }));
    expect(me).toMatchObject({
      name: 'Ana',
      email: 'ana@example.com',
      role: 'owner',
      company: { name: "Ana's company" },
      identities: [{ provider: 'dev', label: 'ana@example.com' }],
    });
    // signing in again reuses the same user
    const again = await json<Me>(
      await call('/api/admin/me', { cookie: await login('ana@example.com') }),
    );
    expect(again.id).toBe(me.id);
  });

  it('companies cannot see or change each other’s sites, devices, events or reports', async () => {
    const a = await setupSite();
    const other = await login('bob@example.com', 'Bob');

    expect(await json<Site[]>(await call('/api/admin/sites', { cookie: other }))).toEqual([]);
    expect(
      (await json<OverviewResponse>(await call('/api/admin/overview', { cookie: other }))).sites,
    ).toEqual([]);
    for (const [method, path] of [
      ['GET', `/api/admin/sites/${a.siteId}`],
      ['PATCH', `/api/admin/sites/${a.siteId}`],
      ['DELETE', `/api/admin/sites/${a.siteId}`],
      ['POST', `/api/admin/sites/${a.siteId}/rotate-key`],
      ['GET', `/api/admin/sites/${a.siteId}/devices`],
      ['PATCH', `/api/admin/sites/${a.siteId}/devices/${a.deviceIds[0]}`],
      ['DELETE', `/api/admin/sites/${a.siteId}/devices/${a.deviceIds[0]}`],
    ] as const) {
      const res = await call(path, {
        method,
        cookie: other,
        body: method === 'PATCH' ? { name: 'hijack' } : undefined,
      });
      expect(res.status, `${method} ${path}`).toBe(404);
    }

    await call('/api/agent/events', {
      token: a.token,
      body: {
        events: [
          { id: crypto.randomUUID(), device_id: a.deviceIds[0], event: 'DOWN', occurred_at: 1 },
        ],
      },
    });
    const theirs = await json<{ total: number }>(
      await call(`/api/admin/events?site_id=${a.siteId}`, { cookie: other }),
    );
    expect(theirs.total).toBe(0);
    const mine = await json<{ total: number }>(
      await call('/api/admin/events', { cookie: a.cookie }),
    );
    expect(mine.total).toBe(1);
    const csv = await (await call('/api/admin/reports/export', { cookie: other })).text();
    expect(csv.trim().split('\r\n')).toHaveLength(1); // header only

    // the owner still sees everything unchanged
    const site = await json<Site>(await call(`/api/admin/sites/${a.siteId}`, { cookie: a.cookie }));
    expect(site.name).toBe('Test Site');
  });

  it('deleting a site removes its events', async () => {
    const f = await setupSite();
    await call('/api/agent/events', {
      token: f.token,
      body: {
        events: [
          { id: crypto.randomUUID(), device_id: f.deviceIds[0], event: 'DOWN', occurred_at: 1 },
        ],
      },
    });
    await call(`/api/admin/sites/${f.siteId}`, { method: 'DELETE', cookie: f.cookie });
    const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM events').first<{ n: number }>();
    expect(n?.n).toBe(0);
  });
});

describe('Telegram sign-in', () => {
  const fields = (over: Record<string, string> = {}) => ({
    id: '777001',
    first_name: 'Sok',
    last_name: 'Dara',
    username: 'sokdara',
    auth_date: String(Math.floor(Date.now() / 1000)),
    ...over,
  });

  it('accepts a correctly signed widget login and creates the user', async () => {
    const res = await call(`/api/auth/telegram/callback?${await telegramQuery(fields())}`);
    expect(res.status).toBe(302);
    expect(location(res)).toBe('https://app.test/');
    const me = await json<Me>(await call('/api/admin/me', { cookie: cookieFrom(res) }));
    expect(me).toMatchObject({
      name: 'Sok Dara',
      email: null,
      role: 'owner',
      identities: [{ provider: 'telegram', label: '@sokdara' }],
    });
  });

  it('rejects a bad hash, a wrong bot token and an old auth_date', async () => {
    const tampered = new URLSearchParams(await telegramQuery(fields()));
    tampered.set('id', '1');
    for (const query of [
      tampered.toString(),
      await telegramQuery(fields(), 'another-bot-token'),
      await telegramQuery(fields({ auth_date: String(Math.floor(Date.now() / 1000) - 7200) })),
    ]) {
      const res = await call(`/api/auth/telegram/callback?${query}`);
      expect(res.status).toBe(302);
      expect(location(res)).toMatch(/^https:\/\/app\.test\/login\?error=/);
      expect(cookieFrom(res)).toBe('');
    }
    const users = await env.DB.prepare('SELECT COUNT(*) AS n FROM users').first<{ n: number }>();
    expect(users?.n).toBe(0);
  });

  it('links Telegram to a signed-in user instead of creating a new one', async () => {
    const cookie = await login('ana@example.com', 'Ana');
    const res = await call(`/api/auth/telegram/callback?${await telegramQuery(fields())}`, {
      cookie,
    });
    expect(location(res)).toBe('https://app.test/');
    const me = await json<Me>(await call('/api/admin/me', { cookie }));
    expect(me.identities.map((i) => i.provider)).toEqual(['dev', 'telegram']);

    // the linked account now signs in as the same user
    const viaTelegram = await call(`/api/auth/telegram/callback?${await telegramQuery(fields())}`);
    const me2 = await json<Me>(await call('/api/admin/me', { cookie: cookieFrom(viaTelegram) }));
    expect(me2.id).toBe(me.id);

    // unlink one; the last one cannot be removed
    expect(
      (await call('/api/admin/me/identities/telegram', { method: 'DELETE', cookie })).status,
    ).toBe(204);
    expect((await call('/api/admin/me/identities/dev', { method: 'DELETE', cookie })).status).toBe(
      409,
    );
  });
});

describe('Google sign-in', () => {
  function idToken(claims: Record<string, unknown>): string {
    const b64 = (o: unknown) => btoa(JSON.stringify(o)).replace(/=+$/, '');
    return `${b64({ alg: 'RS256' })}.${b64(claims)}.sig`;
  }
  const claims = (over: Record<string, unknown> = {}) => ({
    iss: 'https://accounts.google.com',
    aud: 'test-client-id',
    sub: 'google-sub-1',
    email: 'Lina@Example.com',
    email_verified: true,
    name: 'Lina',
    picture: 'https://example.com/p.png',
    exp: Math.floor(Date.now() / 1000) + 600,
    ...over,
  });

  async function startFlow() {
    const start = await call('/api/auth/google/start');
    expect(start.status).toBe(302);
    const url = new URL(location(start));
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(url.searchParams.get('redirect_uri')).toBe('https://app.test/api/auth/google/callback');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    return { state: url.searchParams.get('state') ?? '', cookie: cookieFrom(start, 'nw_oauth') };
  }

  it('completes the code flow with state + PKCE and signs the user up', async () => {
    const { state, cookie } = await startFlow();
    const spy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(Response.json({ id_token: idToken(claims()) }));
    const res = await call(`/api/auth/google/callback?code=abc&state=${state}`, { cookie });
    expect(location(res)).toBe('https://app.test/');

    const body = new URLSearchParams(String(spy.mock.calls[0]?.[1]?.body));
    expect(body.get('code')).toBe('abc');
    expect(body.get('client_secret')).toBe('test-client-secret');
    expect(body.get('code_verifier')?.length).toBeGreaterThan(40);

    const me = await json<Me>(await call('/api/admin/me', { cookie: cookieFrom(res) }));
    expect(me).toMatchObject({
      name: 'Lina',
      email: 'lina@example.com',
      avatar_url: 'https://example.com/p.png',
      identities: [{ provider: 'google', label: 'lina@example.com' }],
    });
  });

  it('rejects a wrong state, another audience and an unverified email', async () => {
    const { state, cookie } = await startFlow();
    const bad = await call(`/api/auth/google/callback?code=abc&state=wrong`, { cookie });
    expect(location(bad)).toContain('/login?error=');

    for (const over of [{ aud: 'someone-else' }, { email_verified: false }]) {
      const flow = await startFlow();
      vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        Response.json({ id_token: idToken(claims(over)) }),
      );
      const res = await call(`/api/auth/google/callback?code=abc&state=${flow.state}`, {
        cookie: flow.cookie,
      });
      expect(location(res)).toContain('/login?error=');
      vi.restoreAllMocks();
    }
    expect(state).not.toBe('');
  });
});

describe('members and invites', () => {
  async function invite(cookie: string, role: 'owner' | 'member' = 'member') {
    const res = await call('/api/admin/invites', { cookie, body: { role } });
    expect(res.status).toBe(201);
    const inv = await json<CreatedInvite>(res);
    return { ...inv, token: inv.url.split('/join/')[1] ?? '' };
  }

  async function join(token: string, email: string, name: string) {
    const use = await call(`/api/auth/invites/${token}/use`, { method: 'POST' });
    expect(use.status).toBe(200);
    return login(email, name, cookieFrom(use, 'nw_invite'));
  }

  it('an invite link adds a member to the company, once', async () => {
    const owner = await login('owner@example.com', 'Owner');
    const inv = await invite(owner);
    expect(inv.url).toMatch(/^https:\/\/app\.test\/join\/[\w-]{20,}$/);

    const info = await call(`/api/auth/invites/${inv.token}`);
    expect(await json(info)).toMatchObject({ company_name: "Owner's company", role: 'member' });

    const memberCookie = await join(inv.token, 'mem@example.com', 'Mem');
    const me = await json<Me>(await call('/api/admin/me', { cookie: memberCookie }));
    expect(me).toMatchObject({ role: 'member', company: { name: "Owner's company" } });

    // used: no second join, and it is gone from the list
    expect((await call(`/api/auth/invites/${inv.token}`)).status).toBe(404);
    expect(await json(await call('/api/admin/invites', { cookie: owner }))).toEqual([]);

    // the member works on the same sites
    const site = await json<Site>(
      await call('/api/admin/sites', { cookie: owner, body: { name: 'Branch 1' } }),
    );
    expect((await call(`/api/admin/sites/${site.id}`, { cookie: memberCookie })).status).toBe(200);
    const members = await json<Member[]>(await call('/api/admin/members', { cookie: owner }));
    expect(members.map((m) => [m.name, m.role])).toEqual([
      ['Owner', 'owner'],
      ['Mem', 'member'],
    ]);
  });

  it('members cannot manage the team; owners keep at least one owner', async () => {
    const owner = await login('owner@example.com', 'Owner');
    const member = await join((await invite(owner)).token, 'mem@example.com', 'Mem');
    const ownerMe = await json<Me>(await call('/api/admin/me', { cookie: owner }));
    const memberMe = await json<Me>(await call('/api/admin/me', { cookie: member }));

    expect((await call('/api/admin/invites', { cookie: member, body: {} })).status).toBe(403);
    expect(
      (await call('/api/admin/company', { method: 'PATCH', cookie: member, body: { name: 'x' } }))
        .status,
    ).toBe(403);
    expect(
      (await call(`/api/admin/members/${ownerMe.id}`, { method: 'DELETE', cookie: member })).status,
    ).toBe(403);

    // the only owner cannot demote or remove themselves
    expect(
      (
        await call(`/api/admin/members/${ownerMe.id}`, {
          method: 'PATCH',
          cookie: owner,
          body: { role: 'member' },
        })
      ).status,
    ).toBe(409);
    expect(
      (await call(`/api/admin/members/${ownerMe.id}`, { method: 'DELETE', cookie: owner })).status,
    ).toBe(409);

    // promote the member, then the first owner may step down
    await call(`/api/admin/members/${memberMe.id}`, {
      method: 'PATCH',
      cookie: owner,
      body: { role: 'owner' },
    });
    expect(
      (
        await call(`/api/admin/members/${ownerMe.id}`, {
          method: 'PATCH',
          cookie: owner,
          body: { role: 'member' },
        })
      ).status,
    ).toBe(200);
    // roles are read from D1 on every request, so the change applies at once
    expect((await call('/api/admin/invites', { cookie: owner })).status).toBe(403);

    // removing a user signs them out
    await call(`/api/admin/members/${ownerMe.id}`, { method: 'DELETE', cookie: member });
    expect((await call('/api/admin/me', { cookie: owner })).status).toBe(401);
  });

  it('owners rename the company; other companies’ members are not found', async () => {
    const owner = await login('owner@example.com', 'Owner');
    const res = await call('/api/admin/company', {
      method: 'PATCH',
      cookie: owner,
      body: { name: 'Acme Security' },
    });
    expect(res.status).toBe(200);
    expect((await json<Me>(await call('/api/admin/me', { cookie: owner }))).company.name).toBe(
      'Acme Security',
    );
    const stranger = await json<Me>(
      await call('/api/admin/me', { cookie: await login('x@example.com', 'X') }),
    );
    expect(
      (await call(`/api/admin/members/${stranger.id}`, { method: 'DELETE', cookie: owner })).status,
    ).toBe(404);
  });

  it('a user of another company cannot use an invite', async () => {
    const owner = await login('owner@example.com', 'Owner');
    await login('busy@example.com', 'Busy'); // owns their own company
    const inv = await invite(owner);
    const use = await call(`/api/auth/invites/${inv.token}/use`, { method: 'POST' });
    const res = await call('/api/auth/dev', {
      body: { name: 'Busy', email: 'busy@example.com' },
      cookie: cookieFrom(use, 'nw_invite'),
    });
    expect(res.status).toBe(409);
  });

  it('reports which sign-in methods are configured', async () => {
    expect(await json(await call('/api/auth/providers'))).toEqual({
      google: true,
      telegram: 'netwatch_test_bot',
      dev: true,
    });
  });
});
