import { env } from 'cloudflare:test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TelegramLinkInfo } from '@netwatch/shared';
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
