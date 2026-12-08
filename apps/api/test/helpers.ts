import { createExecutionContext, env, waitOnExecutionContext } from 'cloudflare:test';
import { vi } from 'vitest';
import worker from '../src/index';
import { hashPassword } from '../src/lib/crypto';

export const ADMIN_EMAIL = 'admin@test.local';
export const ADMIN_PASSWORD = 'correct-horse';

export interface CallOptions {
  method?: string;
  body?: unknown;
  token?: string;
  cookie?: string;
}

/** Calls the Worker in-process and waits for waitUntil() work (Telegram sends) to finish. */
export async function call(path: string, opts: CallOptions = {}): Promise<Response> {
  const headers = new Headers();
  if (opts.body !== undefined) headers.set('content-type', 'application/json');
  if (opts.token) headers.set('authorization', `Bearer ${opts.token}`);
  if (opts.cookie) headers.set('cookie', opts.cookie);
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

export async function createAdmin(): Promise<void> {
  await env.DB.prepare(
    'INSERT OR IGNORE INTO admins (id, email, password_hash, created_at) VALUES (?, ?, ?, ?)',
  )
    .bind(crypto.randomUUID(), ADMIN_EMAIL, await hashPassword(ADMIN_PASSWORD), Date.now())
    .run();
}

export async function login(): Promise<string> {
  await createAdmin();
  const res = await call('/api/admin/login', {
    body: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
  });
  if (res.status !== 200) throw new Error(`login failed: ${res.status}`);
  const setCookie = res.headers.get('set-cookie') ?? '';
  return setCookie.split(';')[0] ?? '';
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
      body: { name: 'Test Site', telegram_chat_id: '-1001234567890' },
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
