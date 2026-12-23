import { Hono } from 'hono';
import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import {
  PAIRING_TTL_MS,
  claimPairingRequestSchema,
  normalizePairingCode,
  pairRequestSchema,
} from '@netwatch/shared';
import type { PairResponse, PairingInfo } from '@netwatch/shared';
import { newAgent } from '../lib/agents';
import { generatePairingCode, sha256Hex } from '../lib/crypto';
import { notFound, readJson } from '../lib/http';
import type { AppEnv } from '../types';

/** Codes one address may have open at a time: anyone can ask for one. */
const MAX_OPEN_PER_IP = 20;

interface PairingRow {
  code: string;
  hostname: string;
  version: string;
  local_ip: string | null;
  site_id: string | null;
  agent_id: string | null;
  expires_at: number;
}

// ---------- Board (mounted at /api/agent/pair, no login: the board has no token yet) ----------

export const agentPairRoutes = new Hono<AppEnv>();

agentPairRoutes.post('/', async (c) => {
  const body = await readJson(c, pairRequestSchema);
  const db = c.env.DB;
  const now = Date.now();
  const secretHash = await sha256Hex(body.secret);
  const row = await db
    .prepare('SELECT * FROM pairings WHERE secret_hash = ? AND expires_at > ?')
    .bind(secretHash, now)
    .first<PairingRow>();

  if (row?.site_id) {
    // Asked again after a lost answer: the token it never got is replaced.
    const agent = await newAgent(db, row.site_id, body);
    await db.batch([
      db.prepare('DELETE FROM agents WHERE id = ?').bind(row.agent_id),
      agent.insert,
      db
        .prepare('UPDATE pairings SET agent_id = ? WHERE code = ?')
        .bind(agent.response.agent_id, row.code),
    ]);
    return c.json<PairResponse>({ status: 'linked', ...agent.response });
  }

  const pending = (code: string, expiresAt: number) =>
    c.json<PairResponse>({
      status: 'pending',
      code: `${code.slice(0, 4)}-${code.slice(4)}`,
      url: `${c.env.APP_URL.replace(/\/$/, '')}/pair/${code}`,
      expires_at: expiresAt,
    });
  if (row) return pending(row.code, row.expires_at);

  const ip = c.req.header('CF-Connecting-IP') ?? null;
  const [, open] = await db.batch<{ n: number }>([
    db.prepare('DELETE FROM pairings WHERE expires_at <= ?').bind(now),
    db.prepare('SELECT COUNT(*) AS n FROM pairings WHERE public_ip IS ?').bind(ip),
  ]);
  if ((open?.results[0]?.n ?? 0) >= MAX_OPEN_PER_IP) {
    throw new HTTPException(429, { message: 'Too many boards are waiting. Try again later.' });
  }
  const code = generatePairingCode();
  await db
    .prepare(
      `INSERT INTO pairings (code, secret_hash, hostname, version, local_ip, public_ip, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      code,
      secretHash,
      body.hostname,
      body.version,
      body.local_ip ?? null,
      ip,
      now + PAIRING_TTL_MS,
    )
    .run();
  return pending(code, now + PAIRING_TTL_MS);
});

// ---------- Dashboard (mounted under /api/admin) ----------

export const pairingRoutes = new Hono<AppEnv>();

const GONE = 'This code is wrong, has expired or was already used. Use the one on the board now.';

async function openPairing(c: Context<AppEnv>, code: string): Promise<PairingRow> {
  const row = await c.env.DB.prepare(
    'SELECT * FROM pairings WHERE code = ? AND site_id IS NULL AND expires_at > ?',
  )
    .bind(code, Date.now())
    .first<PairingRow>();
  if (!row) throw new HTTPException(410, { message: GONE });
  return row;
}

pairingRoutes.get('/pairings/:code', async (c) => {
  const { hostname, version, local_ip, expires_at } = await openPairing(
    c,
    normalizePairingCode(c.req.param('code')),
  );
  return c.json<PairingInfo>({ hostname, version, local_ip, expires_at });
});

pairingRoutes.post('/pairings/:code', async (c) => {
  const { site_id } = await readJson(c, claimPairingRequestSchema);
  const site = await c.env.DB.prepare('SELECT id FROM sites WHERE id = ? AND company_id = ?')
    .bind(site_id, c.get('user').company_id)
    .first();
  if (!site) return notFound('Site');
  // One user wins; a second one scanning the same code gets the message.
  const res = await c.env.DB.prepare(
    'UPDATE pairings SET site_id = ? WHERE code = ? AND site_id IS NULL AND expires_at > ?',
  )
    .bind(site_id, normalizePairingCode(c.req.param('code')), Date.now())
    .run();
  if (res.meta.changes !== 1) throw new HTTPException(410, { message: GONE });
  return c.json({ ok: true });
});
