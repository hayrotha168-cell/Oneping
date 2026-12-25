import { SHUTDOWN_MIN_AGENT_VERSION, compareVersions, isEsp32Agent } from '@netwatch/shared';
import type { SiteRow } from '../types';
import { lastReportTime } from './dailyReport';

/**
 * Shorter than for restarts: a PC someone turns on a little after the time must not go off again.
 */
export const AUTO_SHUTDOWN_GRACE_MS = 5 * 60 * 1000;

/** An agent still sending heartbeats this long after it announced a shutdown did not go off. */
export const SHUTDOWN_FAILED_AFTER_MS = 2 * 60 * 1000;

export type ShutdownFields = Pick<SiteRow, 'auto_shutdown_time' | 'last_auto_shutdown_at'>;

/**
 * Whether the agent must shut its PC down now (it warns for 5 minutes first). The conditional
 * UPDATE hands each day's shutdown out once, so after Cancel on the PC it waits for the next day.
 */
export async function claimShutdown(
  db: D1Database,
  siteId: string,
  site: ShutdownFields,
  agentVersion: string,
  now: number,
): Promise<boolean> {
  if (!site.auto_shutdown_time || isEsp32Agent(agentVersion)) return false;
  if (compareVersions(agentVersion, SHUTDOWN_MIN_AGENT_VERSION) < 0) return false;
  const due = lastReportTime(site.auto_shutdown_time, now);
  if (now - due >= AUTO_SHUTDOWN_GRACE_MS || (site.last_auto_shutdown_at ?? 0) >= due) return false;
  const { meta } = await db
    .prepare(
      `UPDATE sites SET last_auto_shutdown_at = ?2
        WHERE id = ?1 AND last_auto_shutdown_at IS ?3 AND auto_shutdown_time IS ?4`,
    )
    .bind(siteId, due, site.last_auto_shutdown_at, site.auto_shutdown_time)
    .run();
  return meta.changes === 1;
}
