import { env } from 'cloudflare:test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TelegramLinkInfo } from '@netwatch/shared';
import { detectOfflineSites } from '../src/cron';
import { webhookSecret } from '../src/lib/telegram';
import { call, json, login, mockTelegram, setupSite } from './helpers';

afterEach(() => vi.restoreAllMocks());

async function hook(update: unknown, secret?: string) {
  return call('/api/telegram/webhook', {
    body: update,
    headers: {
      'X-Telegram-Bot-Api-Secret-Token': secret ?? (await webhookSecret('test-bot-token')),
    },
  });
}

const groupMessage = (text: string, chatId = -100777, title = 'Resort IT') => ({
  update_id: 1,
  message: { message_id: 5, chat: { id: chatId, type: 'supergroup', title }, text },
});

async function siteRow(id: string) {
  return env.DB.prepare(
    'SELECT telegram_chat_id, telegram_chat_title, telegram_report_chat_id, telegram_report_chat_title, config_version FROM sites WHERE id = ?',
  )
    .bind(id)
    .first<{
      telegram_chat_id: string | null;
      telegram_chat_title: string | null;
      telegram_report_chat_id: string | null;
      telegram_report_chat_title: string | null;
      config_version: number;
    }>();
}

describe('Telegram group linking', () => {
  it('gives a code, sets the webhook, and links groups with /connect and /report', async () => {
    const { cookie, siteId } = await setupSite();
    const tg = mockTelegram();

    const info = await json<TelegramLinkInfo>(
      await call(`/api/admin/sites/${siteId}/telegram`, { cookie }),
    );
    expect(info.code).toMatch(/^[A-Za-z0-9_-]{12}$/);
    expect(info.webhook_ready).toBe(true);
    expect(info.bot_username).toBe('netwatch_test_bot');
    expect(info.alerts).toEqual({ connected: true, title: null }); // set by ID in setupSite
    expect(info.report).toEqual({ connected: false, title: null });
    const calls = tg.spy.mock.calls as [RequestInfo | URL, RequestInit | undefined][];
    const setHook = calls.find((args) => String(args[0]).endsWith('/setWebhook'));
    expect(JSON.parse(String(setHook?.[1]?.body))).toMatchObject({
      url: 'https://app.test/api/telegram/webhook',
    });

    // The same code twice gives the same code.
    const again = await json<TelegramLinkInfo>(
      await call(`/api/admin/sites/${siteId}/telegram`, { cookie }),
    );
    expect(again.code).toBe(info.code);

    const before = (await siteRow(siteId))?.config_version ?? 0;
    tg.spy.mockClear();
    expect((await hook(groupMessage(`/report@netwatch_test_bot ${info.code}`))).status).toBe(200);
    let row = await siteRow(siteId);
    expect(row?.telegram_report_chat_id).toBe('-100777');
    expect(row?.telegram_report_chat_title).toBe('Resort IT');
    expect(row?.config_version).toBe(before + 1);
    expect(tg.texts()[0]).toContain('🏢 Test Site\n📊 ');

    await hook(groupMessage(`/connect ${info.code}`, -100888, 'Alerts'));
    row = await siteRow(siteId);
    expect(row?.telegram_chat_id).toBe('-100888');
    expect(row?.telegram_chat_title).toBe('Alerts');

    // Ordinary chatter is ignored; a wrong code gets an answer.
    tg.spy.mockClear();
    await hook(groupMessage('hello everyone'));
    expect(tg.spy).not.toHaveBeenCalled();
    await hook(groupMessage('/connect WRONGCODE123'));
    expect(tg.texts()[0]).toContain('This code is not valid');
  });

  it('rejects calls without the secret', async () => {
    mockTelegram();
    expect((await hook(groupMessage('/connect x'), 'nope')).status).toBe(401);
  });

  it('follows a group that becomes a supergroup', async () => {
    const { cookie, siteId } = await setupSite();
    mockTelegram();
    await call(`/api/admin/sites/${siteId}`, {
      method: 'PATCH',
      cookie,
      body: { telegram_report_chat_id: '-1001234567890' },
    });
    await hook({
      update_id: 2,
      message: {
        message_id: 9,
        chat: { id: -1001234567890, type: 'group', title: 'Old' },
        migrate_to_chat_id: -1009999,
      },
    });
    const row = await siteRow(siteId);
    expect(row?.telegram_chat_id).toBe('-1009999');
    expect(row?.telegram_report_chat_id).toBe('-1009999');
  });

  it('disconnects one group and changes the code', async () => {
    const { cookie, siteId } = await setupSite();
    mockTelegram();
    const info = await json<TelegramLinkInfo>(
      await call(`/api/admin/sites/${siteId}/telegram`, { cookie }),
    );
    const res = await call(`/api/admin/sites/${siteId}/telegram/disconnect`, {
      cookie,
      body: { kind: 'alerts' },
    });
    expect(res.status).toBe(200);
    const after = await json<TelegramLinkInfo>(
      await call(`/api/admin/sites/${siteId}/telegram`, { cookie }),
    );
    expect(after.alerts.connected).toBe(false);
    expect(after.code).not.toBe(info.code);

    // Another company cannot see the code.
    const other = await login('other@test.local', 'Other');
    expect((await call(`/api/admin/sites/${siteId}/telegram`, { cookie: other })).status).toBe(404);
  });
});

const topicMessage = (text: string, threadId: number, topicName: string) => ({
  update_id: 2,
  message: {
    message_id: 9,
    message_thread_id: threadId,
    is_topic_message: true,
    reply_to_message: { forum_topic_created: { name: topicName } },
    chat: { id: -100555, type: 'supergroup', title: 'Hotel IT' },
    text,
  },
});

type SentBody = { chat_id: string; text: string; message_thread_id?: number };
const sentBodies = (tg: ReturnType<typeof mockTelegram>) =>
  (tg.spy.mock.calls as [RequestInfo | URL, RequestInit | undefined][])
    .filter((args) => String(args[0]).endsWith('/sendMessage'))
    .map((args) => JSON.parse(String(args[1]?.body)) as SentBody);

describe('Telegram topics per device type', () => {
  it('links a topic with /topic and sends that type there, others to the alert group', async () => {
    const f = await setupSite();
    const tg = mockTelegram();
    const { code } = await json<TelegramLinkInfo>(
      await call(`/api/admin/sites/${f.siteId}/telegram`, { cookie: f.cookie }),
    );

    expect((await hook(topicMessage(`/topic ${code} CAMERA`, 42, 'Camera'))).status).toBe(200);
    const confirm = sentBodies(tg).at(-1);
    expect(confirm).toMatchObject({ chat_id: '-100555', message_thread_id: 42 });
    expect(confirm?.text).toContain('This topic will now get the Camera device alerts.');

    const info = await json<TelegramLinkInfo>(
      await call(`/api/admin/sites/${f.siteId}/telegram`, { cookie: f.cookie }),
    );
    expect(info.topics).toEqual([
      { device_type: 'Camera', chat_title: 'Hotel IT', topic_name: 'Camera' },
    ]);

    tg.spy.mockClear();
    const at = Date.UTC(2026, 0, 15, 3, 0);
    const res = await call('/api/agent/events', {
      token: f.token,
      body: {
        events: f.deviceIds.map((device_id) => ({
          id: crypto.randomUUID(),
          device_id,
          event: 'DOWN',
          occurred_at: at,
        })),
      },
    });
    expect(res.status).toBe(200);
    const sent = sentBodies(tg);
    expect(sent.find((b) => b.text.includes('Router (Router)'))).toMatchObject({
      chat_id: '-1001234567890',
    });
    expect(sent.find((b) => b.text.includes('Router (Router)'))?.message_thread_id).toBeUndefined();
    expect(sent.find((b) => b.text.includes('Camera (Camera)'))).toMatchObject({
      chat_id: '-100555',
      message_thread_id: 42,
    });

    const del = await call(`/api/admin/sites/${f.siteId}/telegram/topics/camera`, {
      method: 'DELETE',
      cookie: f.cookie,
    });
    expect(del.status).toBe(204);
    const after = await json<TelegramLinkInfo>(
      await call(`/api/admin/sites/${f.siteId}/telegram`, { cookie: f.cookie }),
    );
    expect(after.topics).toEqual([]);
  });

  it('falls back to the alert group when the topic send fails', async () => {
    const f = await setupSite();
    await env.DB.prepare(
      `INSERT INTO telegram_topics (site_id, device_type, chat_id, thread_id, created_at)
       VALUES (?, 'camera', '-100555', 42, 0)`,
    )
      .bind(f.siteId)
      .run();
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as SentBody;
      return body.message_thread_id
        ? new Response(JSON.stringify({ ok: false, description: 'message thread not found' }), {
            status: 400,
          })
        : new Response(JSON.stringify({ ok: true }), { status: 200 });
    });
    await call('/api/agent/events', {
      token: f.token,
      body: {
        events: [
          { id: crypto.randomUUID(), device_id: f.deviceIds[1], event: 'DOWN', occurred_at: 1 },
        ],
      },
    });
    const bodies = spy.mock.calls.map((a) => JSON.parse(String(a[1]?.body)) as SentBody);
    expect(bodies.map((b) => b.chat_id)).toEqual(['-100555', '-1001234567890']);
  });

  it('asks for a topic, and lists the types for an unknown one', async () => {
    const f = await setupSite();
    const tg = mockTelegram();
    const { code } = await json<TelegramLinkInfo>(
      await call(`/api/admin/sites/${f.siteId}/telegram`, { cookie: f.cookie }),
    );
    await hook(groupMessage(`/topic ${code} Camera`));
    expect(tg.texts().at(-1)).toContain('Send this command inside a topic');
    await hook(topicMessage(`/topic ${code} Fridge`, 7, 'Fridge'));
    expect(tg.texts().at(-1)).toContain('No device type "Fridge". Types:');
    const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM telegram_topics').first<{
      n: number;
    }>();
    expect(n?.n).toBe(0);
  });
});

describe('Alert log and report in a topic', () => {
  const link = async (f: Awaited<ReturnType<typeof setupSite>>) =>
    json<TelegramLinkInfo>(
      await call(`/api/admin/sites/${f.siteId}/telegram`, { cookie: f.cookie }),
    );
  const sendReport = (f: Awaited<ReturnType<typeof setupSite>>) =>
    call(`/api/admin/sites/${f.siteId}/daily-report/send`, { method: 'POST', cookie: f.cookie });
  const testAlert = (f: Awaited<ReturnType<typeof setupSite>>) =>
    call(`/api/admin/sites/${f.siteId}/telegram-test`, { method: 'POST', cookie: f.cookie });

  it('sends each to the topic its command came from, and back to General', async () => {
    const f = await setupSite();
    const tg = mockTelegram();
    const { code } = await link(f);
    await hook(topicMessage(`/connect ${code}`, 11, 'Alerts'));
    expect(sentBodies(tg).at(-1)).toMatchObject({ chat_id: '-100555', message_thread_id: 11 });
    expect(sentBodies(tg).at(-1)?.text).toContain('This topic will now get DOWN / UP alerts.');
    await hook(topicMessage(`/report ${code}`, 12, 'Reports'));
    expect(await link(f)).toMatchObject({
      alerts: { connected: true, title: 'Hotel IT → # Alerts' },
      report: { connected: true, title: 'Hotel IT → # Reports' },
    });

    // Site offline (cron), site back online (heartbeat) and a device type without a topic.
    tg.spy.mockClear();
    const now = Date.now();
    await env.DB.prepare(
      "UPDATE sites SET site_status = 'online', last_heartbeat_at = ? WHERE id = ?",
    )
      .bind(now - 3_600_000, f.siteId)
      .run();
    expect(await detectOfflineSites(env, now)).toEqual([f.siteId]);
    await call('/api/agent/heartbeat', {
      token: f.token,
      body: { agent_version: '0.1.11', statuses: [] },
    });
    await call('/api/agent/events', {
      token: f.token,
      body: {
        events: [
          { id: crypto.randomUUID(), device_id: f.deviceIds[0], event: 'DOWN', occurred_at: now },
        ],
      },
    });
    const alerts = sentBodies(tg);
    expect(alerts).toHaveLength(3);
    for (const b of alerts) expect(b).toMatchObject({ chat_id: '-100555', message_thread_id: 11 });

    tg.spy.mockClear();
    expect((await sendReport(f)).status).toBe(200);
    const form = (tg.spy.mock.calls.at(-1) as [string, RequestInit])[1].body as FormData;
    expect(form.get('chat_id')).toBe('-100555');
    expect(form.get('message_thread_id')).toBe('12');

    await hook(groupMessage(`/connect ${code}`));
    tg.spy.mockClear();
    expect((await testAlert(f)).status).toBe(200);
    expect(sentBodies(tg).at(-1)?.message_thread_id).toBeUndefined();
  });

  it('falls back to the group when the topic is gone, and clears it on disconnect', async () => {
    const f = await setupSite();
    await env.DB.prepare(
      `UPDATE sites SET telegram_thread_id = 11, telegram_report_chat_id = '-100555',
                        telegram_report_thread_id = 12 WHERE id = ?`,
    )
      .bind(f.siteId)
      .run();
    const threads: (string | null)[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const body = init?.body;
      const thread =
        body instanceof FormData
          ? (body.get('message_thread_id') as string | null)
          : String((JSON.parse(String(body)) as SentBody).message_thread_id ?? '') || null;
      threads.push(thread);
      return thread
        ? Response.json(
            { ok: false, description: 'Bad Request: message thread not found' },
            { status: 400 },
          )
        : Response.json({ ok: true });
    });
    expect((await testAlert(f)).status).toBe(200);
    expect((await sendReport(f)).status).toBe(200);
    expect(threads).toEqual(['11', null, '12', null]);

    await call(`/api/admin/sites/${f.siteId}/telegram/disconnect`, {
      body: { kind: 'alerts' },
      cookie: f.cookie,
    });
    const row = await env.DB.prepare(
      'SELECT telegram_thread_id AS a, telegram_report_thread_id AS r FROM sites WHERE id = ?',
    )
      .bind(f.siteId)
      .first();
    expect(row).toEqual({ a: null, r: 12 });
  });
});
