import type { Context, MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { HTTPException } from 'hono/http-exception';
import { sign, verify } from 'hono/jwt';
import { AGENT_DISCONNECTED_ERROR } from '@netwatch/shared';
import type { AppEnv, SessionUser } from '../types';
import { sha256Hex, timingSafeEqualStr } from './crypto';

export const SESSION_COOKIE = 'nw_session';
const SESSION_TTL_SEC = 7 * 24 * 3600;

function unauthorized(message = 'Unauthorized'): never {
  throw new HTTPException(401, { message });
}

/** `Authorization: Bearer <agent_id>.<secret>`; compares SHA-256 hashes in constant time. */
export const agentAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  const header = c.req.header('authorization') ?? '';
  const match = /^Bearer\s+(.+)$/i.exec(header);
  const token = match?.[1]?.trim();
  if (!token) unauthorized();
  const agentId = token.split('.')[0];
  if (!agentId) unauthorized();

  const row = await c.env.DB.prepare(
    'SELECT id, site_id, token_hash, revoked FROM agents WHERE id = ?',
  )
    .bind(agentId)
    .first<{ id: string; site_id: string; token_hash: string; revoked: number }>();
  const hash = await sha256Hex(token);
  // Removed (site deleted) or revoked: say so, so the agent shows its connect form at once.
  if (!row || row.revoked) unauthorized(AGENT_DISCONNECTED_ERROR);
  if (!timingSafeEqualStr(hash, row.token_hash)) unauthorized();

  c.set('agent', { id: row.id, site_id: row.site_id });
  await next();
};

export async function startSession(c: Context<AppEnv>, userId: string): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  const token = await sign(
    { sub: userId, iat: now, exp: now + SESSION_TTL_SEC },
    c.env.JWT_SECRET,
    'HS256',
  );
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    secure: true,
    sameSite: 'Lax',
    path: '/',
    maxAge: SESSION_TTL_SEC,
  });
}

export function endSession(c: Context<AppEnv>): void {
  deleteCookie(c, SESSION_COOKIE, { path: '/', secure: true });
}

/** The user behind the session cookie, or null (no cookie, bad token, user deleted). */
export async function sessionUser(c: Context<AppEnv>): Promise<SessionUser | null> {
  const token = getCookie(c, SESSION_COOKIE);
  if (!token) return null;
  let sub: unknown;
  try {
    sub = (await verify(token, c.env.JWT_SECRET, 'HS256')).sub;
  } catch {
    return null;
  }
  if (typeof sub !== 'string') return null;
  return c.env.DB.prepare('SELECT id, company_id, role FROM users WHERE id = ?')
    .bind(sub)
    .first<SessionUser>();
}

/** Requires a signed-in user; the role and company are read from D1, not from the token. */
export const userAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  const user = await sessionUser(c);
  if (!user) unauthorized('Session expired or invalid');
  c.set('user', user);
  await next();
};

export function requireOwner(c: Context<AppEnv>): void {
  if (c.get('user').role !== 'owner') {
    throw new HTTPException(403, { message: 'Only company owners can do this' });
  }
}
