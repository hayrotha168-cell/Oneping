// Mounted under /api/admin (session required): the user, their company, members and invites.
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import {
  AUTH_PROVIDERS,
  INVITE_TTL_MS,
  createInviteSchema,
  updateCompanySchema,
  updateMemberSchema,
} from '@netwatch/shared';
import type {
  AuthProvider,
  CreatedInvite,
  Identity,
  Invite,
  Me,
  Member,
  Role,
} from '@netwatch/shared';
import { requireOwner } from '../lib/auth';
import { sha256Hex } from '../lib/crypto';
import { notFound, readJson } from '../lib/http';
import { randomToken } from '../lib/oauth';
import type { AppEnv } from '../types';

export const companyRoutes = new Hono<AppEnv>();

interface UserRow {
  id: string;
  name: string;
  email: string | null;
  avatar_url: string | null;
  role: Role;
  created_at: number;
  last_login_at: number | null;
}
interface IdentityRow {
  user_id: string;
  provider: AuthProvider;
  subject: string;
  email: string | null;
  username: string | null;
}

const identityLabel = (i: IdentityRow): string =>
  i.email ?? (i.username ? `@${i.username}` : `id ${i.subject}`);

async function identitiesOf(db: D1Database, userIds: string[]): Promise<Map<string, Identity[]>> {
  const map = new Map<string, Identity[]>();
  if (userIds.length === 0) return map;
  const { results } = await db
    .prepare(
      `SELECT user_id, provider, subject, email, username FROM user_identities
        WHERE user_id IN (SELECT value FROM json_each(?)) ORDER BY created_at`,
    )
    .bind(JSON.stringify(userIds))
    .all<IdentityRow>();
  for (const r of results) {
    const list = map.get(r.user_id) ?? [];
    list.push({ provider: r.provider, label: identityLabel(r) });
    map.set(r.user_id, list);
  }
  return map;
}

// ---------- Me ----------

companyRoutes.get('/me', async (c) => {
  const db = c.env.DB;
  const { id } = c.get('user');
  const row = await db
    .prepare(
      `SELECT u.id, u.name, u.email, u.avatar_url, u.role, c.id AS company_id, c.name AS company_name
         FROM users u JOIN companies c ON c.id = u.company_id WHERE u.id = ?`,
    )
    .bind(id)
    .first<UserRow & { company_id: string; company_name: string }>();
  if (!row) throw new HTTPException(401, { message: 'Unauthorized' });
  const identities = (await identitiesOf(db, [id])).get(id) ?? [];
  return c.json<Me>({
    id: row.id,
    name: row.name,
    email: row.email,
    avatar_url: row.avatar_url,
    role: row.role,
    company: { id: row.company_id, name: row.company_name },
    identities,
  });
});

/** Unlinks a sign-in method; the last one cannot be removed (the user would be locked out). */
companyRoutes.delete('/me/identities/:provider', async (c) => {
  const provider = c.req.param('provider');
  if (!(AUTH_PROVIDERS as readonly string[]).includes(provider)) notFound('Sign-in method');
  const { id } = c.get('user');
  const res = await c.env.DB.prepare(
    `DELETE FROM user_identities WHERE user_id = ? AND provider = ?
        AND (SELECT COUNT(*) FROM user_identities WHERE user_id = ?) > 1`,
  )
    .bind(id, provider, id)
    .run();
  if (res.meta.changes === 0) {
    throw new HTTPException(409, {
      message: 'Link another sign-in method before removing this one',
    });
  }
  return c.body(null, 204);
});

// ---------- Company ----------

companyRoutes.patch('/company', async (c) => {
  requireOwner(c);
  const body = await readJson(c, updateCompanySchema);
  await c.env.DB.prepare('UPDATE companies SET name = ? WHERE id = ?')
    .bind(body.name, c.get('user').company_id)
    .run();
  return c.json({ id: c.get('user').company_id, name: body.name });
});

// ---------- Members ----------

companyRoutes.get('/members', async (c) => {
  const db = c.env.DB;
  const { results } = await db
    .prepare(
      `SELECT id, name, email, avatar_url, role, created_at, last_login_at FROM users
        WHERE company_id = ? ORDER BY role = 'owner' DESC, name`,
    )
    .bind(c.get('user').company_id)
    .all<UserRow>();
  const ids = await identitiesOf(
    db,
    results.map((r) => r.id),
  );
  return c.json<Member[]>(results.map((r) => ({ ...r, identities: ids.get(r.id) ?? [] })));
});

/** Statement guard: the company keeps at least one owner after the change. */
const KEEPS_AN_OWNER = `(SELECT COUNT(*) FROM users WHERE company_id = ? AND role = 'owner' AND id <> ?) > 0`;

companyRoutes.patch('/members/:id', async (c) => {
  requireOwner(c);
  const body = await readJson(c, updateMemberSchema);
  const { company_id } = c.get('user');
  const id = c.req.param('id');
  const res = await c.env.DB.prepare(
    `UPDATE users SET role = ? WHERE id = ? AND company_id = ?
        AND (? = 'owner' OR ${KEEPS_AN_OWNER})`,
  )
    .bind(body.role, id, company_id, body.role, company_id, id)
    .run();
  if (res.meta.changes === 0) await memberMissingOrLastOwner(c.env.DB, company_id, id);
  return c.json({ id, role: body.role });
});

companyRoutes.delete('/members/:id', async (c) => {
  requireOwner(c);
  const { company_id } = c.get('user');
  const id = c.req.param('id');
  const res = await c.env.DB.prepare(
    `DELETE FROM users WHERE id = ? AND company_id = ? AND ${KEEPS_AN_OWNER}`,
  )
    .bind(id, company_id, company_id, id)
    .run();
  if (res.meta.changes === 0) await memberMissingOrLastOwner(c.env.DB, company_id, id);
  return c.body(null, 204);
});

async function memberMissingOrLastOwner(db: D1Database, companyId: string, id: string) {
  const exists = await db
    .prepare('SELECT 1 FROM users WHERE id = ? AND company_id = ?')
    .bind(id, companyId)
    .first();
  if (!exists) notFound('Member');
  throw new HTTPException(409, { message: 'A company needs at least one owner' });
}

// ---------- Invites ----------

companyRoutes.get('/invites', async (c) => {
  requireOwner(c);
  const { results } = await c.env.DB.prepare(
    `SELECT i.id, i.role, i.created_at, i.expires_at, u.name AS created_by_name
       FROM invites i LEFT JOIN users u ON u.id = i.created_by
      WHERE i.company_id = ? AND i.used_at IS NULL AND i.expires_at > ?
      ORDER BY i.created_at DESC`,
  )
    .bind(c.get('user').company_id, Date.now())
    .all<Invite>();
  return c.json(results);
});

companyRoutes.post('/invites', async (c) => {
  requireOwner(c);
  const body = await readJson(c, createInviteSchema);
  const user = c.get('user');
  const token = randomToken(24);
  const now = Date.now();
  const invite = {
    id: crypto.randomUUID(),
    role: body.role,
    created_at: now,
    expires_at: now + INVITE_TTL_MS,
  };
  await c.env.DB.prepare(
    `INSERT INTO invites (id, company_id, role, token_hash, created_by, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      invite.id,
      user.company_id,
      invite.role,
      await sha256Hex(token),
      user.id,
      now,
      invite.expires_at,
    )
    .run();
  const me = await c.env.DB.prepare('SELECT name FROM users WHERE id = ?')
    .bind(user.id)
    .first<{ name: string }>();
  return c.json<CreatedInvite>(
    {
      ...invite,
      created_by_name: me?.name ?? null,
      url: `${c.env.APP_URL.replace(/\/$/, '')}/join/${token}`,
    },
    201,
  );
});

companyRoutes.delete('/invites/:id', async (c) => {
  requireOwner(c);
  const res = await c.env.DB.prepare('DELETE FROM invites WHERE id = ? AND company_id = ?')
    .bind(c.req.param('id'), c.get('user').company_id)
    .run();
  if (res.meta.changes === 0) notFound('Invite');
  return c.body(null, 204);
});
