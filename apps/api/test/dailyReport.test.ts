import {
  createExecutionContext,
  createScheduledController,
  env,
  waitOnExecutionContext,
} from 'cloudflare:test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import worker from '../src/index';
import { lastReportTime } from '../src/lib/dailyReport';
import { call, json, login, mockTelegram, setupSite } from './helpers';

afterEach(() => vi.restoreAllMocks());

async function runCron(at: number) {
  const ctx = createExecutionContext();
  await worker.scheduled(
    createScheduledController({ scheduledTime: at, cron: '* * * * *' }),
    env,
    ctx,
  );
  await waitOnExecutionContext(ctx);
}

/** Telegram sendDocument calls captured by mockTelegram(). */
function documents(spy: ReturnType<typeof mockTelegram>['spy']) {
  const calls = spy.mock.calls as [RequestInfo | URL, RequestInit | undefined][];
  return calls
    .filter((args) => String(args[0]).endsWith('/sendDocument'))
    .map((args) => {
      const form = (args[1] as RequestInit).body as FormData;
      return {
        chat: String(form.get('chat_id')),
        caption: String(form.get('caption')),
        file: form.get('document') as File,
      };
    });
}

/** HH:MM in Phnom Penh for a UTC instant. */
const localHm = (ms: number) => new Date(ms + 7 * 3600_000).toISOString().slice(11, 16);

const REPORT_CHAT = '-1009876543210';

describe('daily report', () => {
  it('computes the latest scheduled time in Phnom Penh', () => {
    const at = Date.UTC(2026, 11, 9, 2, 0); // 09:00 ICT
    expect(lastReportTime('08:00', at)).toBe(Date.UTC(2026, 11, 9, 1, 0));
    expect(lastReportTime('10:30', at)).toBe(Date.UTC(2026, 11, 8, 3, 30)); // yesterday
    expect(lastReportTime('00:00', Date.UTC(2026, 11, 8, 17, 0))).toBe(
      Date.UTC(2026, 11, 8, 17, 0),
    );
  });

  it('saves the report chat and time, and validates them', async () => {
    const f = await setupSite();
    const ok = await call(`/api/admin/sites/${f.siteId}`, {
      method: 'PATCH',
      cookie: f.cookie,
      body: { telegram_report_chat_id: REPORT_CHAT, report_time: '07:30' },
    });
    expect(ok.status).toBe(200);
    const site = await json<{
      telegram_chat_id: string;
      telegram_report_chat_id: string;
      report_time: string;
    }>(ok);
    expect(site.telegram_report_chat_id).toBe(REPORT_CHAT);
    expect(site.telegram_chat_id).toBe('-1001234567890'); // alert log unchanged
    expect(site.report_time).toBe('07:30');

    for (const report_time of ['7:30', '24:00', '08:60']) {
      const bad = await call(`/api/admin/sites/${f.siteId}`, {
        method: 'PATCH',
        cookie: f.cookie,
        body: { report_time },
      });
      expect(bad.status).toBe(400);
    }
  });

  it('downloads a PDF, only for the own company', async () => {
    const f = await setupSite();
    const res = await call(`/api/admin/sites/${f.siteId}/daily-report`, { cookie: f.cookie });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/pdf');
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe('%PDF-');

    const other = await login('other@test.local', 'Other');
    expect(
      (await call(`/api/admin/sites/${f.siteId}/daily-report`, { cookie: other })).status,
    ).toBe(404);
  });

  it('sends the report to the report chat at its time, once, and retries a failed send', async () => {
    const f = await setupSite();
    const now = Date.now();
    await call(`/api/admin/sites/${f.siteId}`, {
      method: 'PATCH',
      cookie: f.cookie,
      body: { telegram_report_chat_id: REPORT_CHAT, report_time: localHm(now) },
    });

    // Telegram fails first: the claim is released and the next minute retries.
    const failing = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(
        async () => new Response('{"ok":false,"description":"chat not found"}', { status: 400 }),
      );
    await runCron(now);
    expect(failing).toHaveBeenCalledTimes(1);
    failing.mockRestore();

    const tg = mockTelegram();
    await runCron(now + 60_000);
    await runCron(now + 120_000); // already sent: no second report
    const docs = documents(tg.spy);
    expect(docs).toHaveLength(1);
    expect(docs[0]?.chat).toBe(REPORT_CHAT);
    expect(docs[0]?.caption).toContain('Daily report — Test Site');
    expect(docs[0]?.file.type).toBe('application/pdf');
    expect(docs[0]?.file.name).toMatch(/^OnePing-Test-Site-\d{4}-\d{2}-\d{2}\.pdf$/);
  });

  it('skips a report time that passed more than an hour ago, and sites without a report chat', async () => {
    const f = await setupSite();
    const now = Date.now();
    const tg = mockTelegram();
    await runCron(now); // no report chat yet
    await call(`/api/admin/sites/${f.siteId}`, {
      method: 'PATCH',
      cookie: f.cookie,
      body: { telegram_report_chat_id: REPORT_CHAT, report_time: localHm(now - 2 * 3600_000) },
    });
    await runCron(now);
    expect(documents(tg.spy)).toHaveLength(0);
  });

  it('"send now" posts the PDF to the report chat', async () => {
    const f = await setupSite();
    const tg = mockTelegram();
    const none = await call(`/api/admin/sites/${f.siteId}/daily-report/send`, {
      method: 'POST',
      cookie: f.cookie,
    });
    expect(none.status).toBe(400);
    await call(`/api/admin/sites/${f.siteId}`, {
      method: 'PATCH',
      cookie: f.cookie,
      body: { telegram_report_chat_id: REPORT_CHAT },
    });
    const res = await call(`/api/admin/sites/${f.siteId}/daily-report/send`, {
      method: 'POST',
      cookie: f.cookie,
    });
    expect(res.status).toBe(200);
    expect(documents(tg.spy).map((d) => d.chat)).toEqual([REPORT_CHAT]);
  });
});
