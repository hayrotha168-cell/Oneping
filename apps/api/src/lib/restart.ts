import {
  RESTART_MIN_AGENT_VERSION,
  RESTART_REQUEST_TTL_MS,
  compareVersions,
} from '@netwatch/shared';
import type { SiteRow } from '../types';
import { lastReportTime } from './dailyReport';

/** A scheduled restart missed by more than this (agent offline) waits for the next day. */
export const AUTO_RESTART_GRACE_MS = 15 * 60 * 1000;

export type RestartFields = Pick<
  SiteRow,
  'agent_restart_at' | 'auto_restart_time' | 'last_auto_restart_at'
>;

/** A user asked for a restart and it is not too old to carry out. */
export const restartWaiting = (at: number | null, now: number) =>
  at !== null && now - at < RESTART_REQUEST_TTL_MS;

/**
 * Whether the agent must restart now: a user asked for it, or its daily time has come. The
 * conditional UPDATE hands each restart out once, so an agent can never end up in a restart loop.
 */
export async function claimRestart(
  db: D1Database,
  siteId: string,
  site: RestartFields,
  agentVersion: string,
  now: number,
): Promise<boolean> {
  if (compareVersions(agentVersion, RESTART_MIN_AGENT_VERSION) < 0) return false;
  const asked = restartWaiting(site.agent_restart_at, now);
  const due = site.auto_restart_time ? lastReportTime(site.auto_restart_time, now) : null;
  const scheduled =
    due !== null && now - due < AUTO_RESTART_GRACE_MS && (site.last_auto_restart_at ?? 0) < due;
  if (!asked && !scheduled) return false;
  const { meta } = await db
    .prepare(
      `UPDATE sites SET agent_restart_at = NULL, last_auto_restart_at = ?2
        WHERE id = ?1 AND agent_restart_at IS ?3 AND last_auto_restart_at IS ?4`,
    )
    .bind(
      siteId,
      scheduled ? due : site.last_auto_restart_at,
      site.agent_restart_at,
      site.last_auto_restart_at,
    )
    .run();
  return meta.changes === 1;
}
