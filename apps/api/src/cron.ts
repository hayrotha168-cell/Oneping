import { SITE_OFFLINE_AFTER_MS } from '@netwatch/shared';
import { insertEvents } from './lib/events';
import { REPORT_GRACE_MS, buildDailyReport, lastReportTime } from './lib/dailyReport';
import { sendSiteAlert, sendSiteReport, siteOfflineMessage } from './lib/telegram';
import type { SiteRow } from './types';

/**
 * Marks online sites with a stale heartbeat as offline, except while their agent installs an
 * update (`agent_updating_until`; afterwards the alert goes out if it still has not come back).
 * The conditional UPDATE means each
 * outage is alerted exactly once; the next heartbeat flips the site back online. Sites with
 * `offline_alert = 0`, or whose PC was shut down on schedule (`agent_shutdown_at`), still change
 * status and log the event, but send no Telegram message.
 */
export async function detectOfflineSites(env: Env, now: number): Promise<string[]> {
  const { results } = await env.DB.prepare(
    `UPDATE sites SET site_status = 'offline'
      WHERE site_status = 'online' AND last_heartbeat_at IS NOT NULL AND last_heartbeat_at < ?1
        AND (agent_updating_until IS NULL OR agent_updating_until <= ?2)
      RETURNING id, name, telegram_chat_id, telegram_thread_id, offline_alert,
                agent_shutdown_at`,
  )
    .bind(now - SITE_OFFLINE_AFTER_MS, now)
    .all<
      Pick<
        SiteRow,
        | 'id'
        | 'name'
        | 'telegram_chat_id'
        | 'telegram_thread_id'
        | 'offline_alert'
        | 'agent_shutdown_at'
      >
    >();

  for (const site of results) {
    await insertEvents(
      env.DB,
      site.id,
      [
        {
          id: crypto.randomUUID(),
          device_id: null,
          event: 'SITE_OFFLINE',
          latency_ms: null,
          downtime_sec: null,
          occurred_at: now,
        },
      ],
      now,
    );
    if (site.offline_alert === 1 && site.agent_shutdown_at === null)
      await sendSiteAlert(env, site, siteOfflineMessage(site.name));
  }
  return results.map((s) => s.id);
}

/**
 * Sends each site's daily PDF to its report chat at its report time (checked every minute).
 * Claiming the slot with a conditional UPDATE means a report goes out once even if two cron
 * runs overlap; a failed send releases the claim so the next minute retries (within the hour).
 */
export async function sendDailyReports(env: Env, now: number): Promise<string[]> {
  if (!env.TELEGRAM_BOT_TOKEN) return [];
  const { results: sites } = await env.DB.prepare(
    `SELECT id, company_id, name, telegram_report_chat_id, telegram_report_thread_id,
            report_time, last_report_at
       FROM sites WHERE telegram_report_chat_id IS NOT NULL`,
  ).all<
    Pick<
      SiteRow,
      | 'id'
      | 'company_id'
      | 'name'
      | 'telegram_report_chat_id'
      | 'telegram_report_thread_id'
      | 'report_time'
      | 'last_report_at'
    >
  >();
  const sent: string[] = [];
  for (const site of sites) {
    const due = lastReportTime(site.report_time, now);
    if (now - due >= REPORT_GRACE_MS || (site.last_report_at ?? 0) >= due) continue;
    const claim = await env.DB.prepare(
      `UPDATE sites SET last_report_at = ?
        WHERE id = ? AND (last_report_at IS NULL OR last_report_at < ?)`,
    )
      .bind(due, site.id, due)
      .run();
    if (claim.meta.changes !== 1) continue;
    let ok = false;
    try {
      const report = await buildDailyReport(env.DB, site, due, now);
      const result = await sendSiteReport(env, site, report);
      ok = result.ok;
    } catch (err) {
      console.warn(
        `daily report failed for site ${site.id}: ${err instanceof Error ? err.message : 'error'}`,
      );
    }
    if (ok) {
      sent.push(site.id);
    } else {
      await env.DB.prepare(
        'UPDATE sites SET last_report_at = ? WHERE id = ? AND last_report_at = ?',
      )
        .bind(site.last_report_at, site.id, due)
        .run();
    }
  }
  return sent;
}
