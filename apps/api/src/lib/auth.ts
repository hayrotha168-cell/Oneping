import type { Context, MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { HTTPException } from 'hono/http-exception';
import { sign, verify } from 'hono/jwt';
import type { AppEnv } from '../types';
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
  if (!row || row.revoked || !timingSafeEqualStr(hash, row.token_hash)) unauthorized();

  c.set('agent', { id: row.id, site_id: row.site_id });
  await next();
};

export async function startAdminSession(c: Context<AppEnv>, adminId: string): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  const token = await sign(
    { sub: adminId, iat: now, exp: now + SESSION_TTL_SEC },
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

export function endAdminSession(c: Context<AppEnv>): void {
  deleteCookie(c, SESSION_COOKIE, { path: '/', secure: true });
}

export const adminAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  const token = getCookie(c, SESSION_COOKIE);
  if (!token) unauthorized();
  let sub: unknown;
  try {
    const payload = await verify(token, c.env.JWT_SECRET, 'HS256');
    sub = payload.sub;
  } catch {
    unauthorized('Session expired or invalid');
  }
  if (typeof sub !== 'string') unauthorized();
  c.set('adminId', sub);
  await next();
};
