import { createExecutionContext, env, waitOnExecutionContext } from 'cloudflare:test';
import { vi } from 'vitest';
import worker from '../src/index';

export const ADMIN_EMAIL = 'admin@test.local';

export interface CallOptions {
  method?: string;
  body?: unknown;
  token?: string;
  cookie?: string;
  headers?: Record<string, string>;
}

/** Calls the Worker in-process and waits for waitUntil() work (Telegram sends) to finish. */
export async function call(path: string, opts: CallOptions = {}): Promise<Response> {
  const headers = new Headers();
  if (opts.body !== undefined) headers.set('content-type', 'application/json');
  if (opts.token) headers.set('authorization', `Bearer ${opts.token}`);
  if (opts.cookie) headers.set('cookie', opts.cookie);
  for (const [k, v] of Object.entries(opts.headers ?? {})) headers.set(k, v);
  const req = new Request(`https://api.test${path}`, {
    method: opts.method ?? (opts.body !== undefined ? 'POST' : 'GET'),
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const ctx = createExecutionContext();
  const res = await worker.fetch(req, env, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

export async function json<T>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

/** Stubs fetch so Telegram calls are captured instead of sent. Returns the sent texts. */
export function mockTelegram(): { texts: () => string[]; spy: ReturnType<typeof vi.spyOn> } {
  const spy = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
  const texts = () =>
    spy.mock.calls.map((args) => {
      const init = args[1] as RequestInit | undefined;
      return (JSON.parse(String(init?.body ?? '{}')) as { text: string }).text;
    });
  return { texts, spy };
}

/** First cookie value from a response's Set-Cookie header ("name=value"). */
export function cookieFrom(res: Response, name = 'nw_session'): string {
  const all = res.headers.getSetCookie?.() ?? [res.headers.get('set-cookie') ?? ''];
  const hit = all.find((c) => c.startsWith(`${name}=`)) ?? '';
  return hit.split(';')[0] ?? '';
}

/** Signs in with the dev login; each new email becomes the owner of a new company. */
export async function login(email = ADMIN_EMAIL, name = 'Test Admin', cookie?: string) {
  const res = await call('/api/auth/dev', { body: { name, email }, cookie });
  if (res.status !== 200) throw new Error(`login failed: ${res.status} ${await res.text()}`);
  return cookieFrom(res);
}

export interface Fixture {
  cookie: string;
  siteId: string;
  installKey: string;
  deviceIds: string[];
  token: string;
  agentId: string;
}

/** Admin session + site (with Telegram chat) + 2 devices + registered agent. */
export async function setupSite(): Promise<Fixture> {
  const cookie = await login();
  const site = await json<{ id: string; install_key: string }>(
    await call('/api/admin/sites', {
      cookie,
      body: { name: 'Test Site', telegram_chat_id: '-1001234567890', add_default_devices: false },
    }),
  );
  const deviceIds: string[] = [];
  for (const [name, ip, type] of [
    ['Router', '10.0.0.1', 'router'],
    ['Camera', '10.0.0.20', 'camera'],
  ]) {
    const d = await json<{ id: string }>(
      await call(`/api/admin/sites/${site.id}/devices`, { cookie, body: { name, ip, type } }),
    );
    deviceIds.push(d.id);
  }
  const reg = await json<{ agent_id: string; agent_token: string }>(
    await call('/api/agent/register', {
      body: { install_key: site.install_key, hostname: 'PC-01', version: '0.1.0' },
    }),
  );
  return {
    cookie,
    siteId: site.id,
    installKey: site.install_key,
    deviceIds,
    token: reg.agent_token,
    agentId: reg.agent_id,
  };
}
