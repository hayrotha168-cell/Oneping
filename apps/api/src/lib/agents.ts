import type { RegisterResponse } from '@netwatch/shared';
import { generateAgentToken, sha256Hex } from './crypto';

/** A new agent for the site: the response holding its token, and the statement that stores it. */
export async function newAgent(
  db: D1Database,
  siteId: string,
  info: { hostname: string; version: string },
): Promise<{ response: RegisterResponse; insert: D1PreparedStatement }> {
  const agentId = crypto.randomUUID();
  const token = generateAgentToken(agentId);
  return {
    response: { agent_id: agentId, agent_token: token, site_id: siteId },
    insert: db
      .prepare(
        `INSERT INTO agents (id, site_id, token_hash, hostname, version, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .bind(agentId, siteId, await sha256Hex(token), info.hostname, info.version, Date.now()),
  };
}
