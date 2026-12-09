import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { buildDailyReport } from '../lib/dailyReport';
import { notFound } from '../lib/http';
import { sendTelegramDocument } from '../lib/telegram';
import type { AppEnv, SiteRow } from '../types';

/** Daily PDF report: preview download and "send now" (the cron sends it on schedule). */
export const dailyReportRoutes = new Hono<AppEnv>();

async function ownSite(c: { env: Env; get: (k: 'user') => { company_id: string } }, id: string) {
  const site = await c.env.DB.prepare('SELECT * FROM sites WHERE id = ? AND company_id = ?')
    .bind(id, c.get('user').company_id)
    .first<SiteRow>();
  if (!site) notFound('Site');
  return site;
}

/** The report for the 24 hours ending now, as a PDF download. */
dailyReportRoutes.get('/sites/:id/daily-report', async (c) => {
  const site = await ownSite(c, c.req.param('id'));
  const now = Date.now();
  const report = await buildDailyReport(c.env.DB, site, now, now);
  return new Response(report.pdf, {
    headers: {
      'content-type': 'application/pdf',
      'content-disposition': `attachment; filename="${report.fileName}"`,
      'cache-control': 'no-store',
    },
  });
});

/** Sends the last 24 hours' report to the report chat now (does not move the schedule). */
dailyReportRoutes.post('/sites/:id/daily-report/send', async (c) => {
  const site = await ownSite(c, c.req.param('id'));
  if (!site.telegram_report_chat_id) {
    throw new HTTPException(400, { message: 'Site has no Telegram report chat ID' });
  }
  if (!c.env.TELEGRAM_BOT_TOKEN) {
    throw new HTTPException(503, { message: 'TELEGRAM_BOT_TOKEN is not configured' });
  }
  const now = Date.now();
  const report = await buildDailyReport(c.env.DB, site, now, now);
  const result = await sendTelegramDocument(
    c.env,
    site.telegram_report_chat_id,
    { name: report.fileName, type: 'application/pdf', bytes: report.pdf },
    report.caption,
  );
  if (!result.ok) throw new HTTPException(502, { message: `Telegram error: ${result.error}` });
  return c.json({ ok: true });
});
