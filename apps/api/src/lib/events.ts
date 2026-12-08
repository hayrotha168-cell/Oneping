import type { EventInsert } from '../types';

/**
 * Inserts events idempotently (INSERT OR IGNORE by id) in one statement.
 * Returns the ids that were newly inserted; duplicates are already stored.
 */
export async function insertEvents(
  db: D1Database,
  siteId: string,
  events: EventInsert[],
  receivedAt: number,
): Promise<Set<string>> {
  if (events.length === 0) return new Set();
  const { results } = await db
    .prepare(
      `INSERT OR IGNORE INTO events
         (id, site_id, device_id, event, latency_ms, downtime_sec, occurred_at, received_at)
       SELECT json_extract(value, '$.id'), ?1, json_extract(value, '$.device_id'),
              json_extract(value, '$.event'), json_extract(value, '$.latency_ms'),
              json_extract(value, '$.downtime_sec'), json_extract(value, '$.occurred_at'), ?2
         FROM json_each(?3)
       RETURNING id`,
    )
    .bind(siteId, receivedAt, JSON.stringify(events))
    .all<{ id: string }>();
  return new Set(results.map((r) => r.id));
}
