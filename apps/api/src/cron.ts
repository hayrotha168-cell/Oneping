import { SITE_OFFLINE_AFTER_MS } from '@netwatch/shared';
import { insertEvents } from './lib/events';
import { sendTelegram, siteOfflineMessage } from './lib/telegram';
import type { SiteRow } from './types';

/**
 * Marks online sites with a stale heartbeat as offline. The conditional UPDATE means each
 * outage is alerted exactly once; the next heartbeat flips the site back online.
 */
export async function detectOfflineSites(env: Env, now: number): Promise<string[]> {
  const { results } = await env.DB.prepare(
    `UPDATE sites SET site_status = 'offline'
      WHERE site_status = 'online' AND last_heartbeat_at IS NOT NULL AND last_heartbeat_at < ?
      RETURNING id, name, telegram_chat_id`,
  )
    .bind(now - SITE_OFFLINE_AFTER_MS)
    .all<Pick<SiteRow, 'id' | 'name' | 'telegram_chat_id'>>();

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
    await sendTelegram(env, site.telegram_chat_id, siteOfflineMessage(site.name));
  }
  return results.map((s) => s.id);
}
