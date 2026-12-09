import { companySeed } from './companySeed';
import type { Context } from 'hono';
import { deleteCookie, getCookie } from 'hono/cookie';
import type { Role } from '@netwatch/shared';
import type { AppEnv } from '../types';
import { sessionUser } from './auth';
import { sha256Hex } from './crypto';
import type { ExternalProfile } from './oauth';

export const INVITE_COOKIE = 'nw_invite';
const PROVIDER_NAMES = { google: 'Google', telegram: 'Telegram', dev: 'Dev' } as const;

/** A sign-in that cannot complete; its message is shown on the login page. */
export class SignInError extends Error {}

interface InviteRow {
  id: string;
  company_id: string;
  role: Role;
  expires_at: number;
}

export async function findValidInvite(
  db: D1Database,
  token: string,
  now: number,
): Promise<(InviteRow & { company_name: string }) | null> {
  return db
    .prepare(
      `SELECT i.id, i.company_id, i.role, i.expires_at, c.name AS company_name
         FROM invites i JOIN companies c ON c.id = i.company_id
        WHERE i.token_hash = ? AND i.used_at IS NULL AND i.expires_at > ?`,
    )
    .bind(await sha256Hex(token), now)
    .first<InviteRow & { company_name: string }>();
}

const identityInsert = (db: D1Database, userId: string, p: ExternalProfile, now: number) =>
  db
    .prepare(
      `INSERT INTO user_identities (provider, subject, user_id, email, username, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .bind(p.provider, p.subject, userId, p.email, p.username, now);

/**
 * Applies the sign-in rule and returns the user id to start a session for:
 * known identity → that user; new identity + session → link it; new identity + invite cookie →
 * join that company; otherwise → new user who owns a new company.
 */
export async function completeSignIn(c: Context<AppEnv>, p: ExternalProfile): Promise<string> {
  const db = c.env.DB;
  const now = Date.now();
  const inviteToken = getCookie(c, INVITE_COOKIE);
  if (inviteToken) deleteCookie(c, INVITE_COOKIE, { path: '/api/auth', secure: true });
  const invite = inviteToken ? await findValidInvite(db, inviteToken, now) : null;
  if (inviteToken && !invite) throw new SignInError('This invite link has expired or was used');

  const current = await sessionUser(c);
  const known = await db
    .prepare(
      `SELECT u.id, u.company_id FROM user_identities i JOIN users u ON u.id = i.user_id
        WHERE i.provider = ? AND i.subject = ?`,
    )
    .bind(p.provider, p.subject)
    .first<{ id: string; company_id: string }>();

  let userId: string;
  if (known) {
    if (current && current.id !== known.id) {
      throw new SignInError(
        `This ${PROVIDER_NAMES[p.provider]} account already belongs to another OnePing user`,
      );
    }
    if (invite && invite.company_id !== known.company_id) {
      throw new SignInError(
        'You already belong to another company. Ask its owner to remove you, then use the invite again.',
      );
    }
    userId = known.id;
    await db
      .prepare(
        'UPDATE user_identities SET email = ?, username = ? WHERE provider = ? AND subject = ?',
      )
      .bind(p.email, p.username, p.provider, p.subject)
      .run();
  } else if (current) {
    userId = current.id;
    await identityInsert(db, userId, p, now).run();
  } else if (invite) {
    userId = crypto.randomUUID();
    const [claimed] = await db.batch([
      db
        .prepare('UPDATE invites SET used_at = ?, used_by = ? WHERE id = ? AND used_at IS NULL')
        .bind(now, userId, invite.id),
      db
        .prepare(
          `INSERT INTO users (id, company_id, role, name, email, avatar_url, created_at)
           SELECT ?, ?, ?, ?, ?, ?, ? WHERE changes() = 1`,
        )
        .bind(userId, invite.company_id, invite.role, p.name, p.email, p.avatar_url, now),
      db
        .prepare(
          `INSERT INTO user_identities (provider, subject, user_id, email, username, created_at)
           SELECT ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM users WHERE id = ?)`,
        )
        .bind(p.provider, p.subject, userId, p.email, p.username, now, userId),
    ]);
    if ((claimed?.meta.changes ?? 0) === 0) {
      throw new SignInError('This invite link has expired or was used');
    }
  } else {
    userId = crypto.randomUUID();
    const companyId = crypto.randomUUID();
    await db.batch([
      db
        .prepare('INSERT INTO companies (id, name, created_at) VALUES (?, ?, ?)')
        .bind(companyId, `${p.name}'s company`.slice(0, 120), now),
      db
        .prepare(
          `INSERT INTO users (id, company_id, role, name, email, avatar_url, created_at)
           VALUES (?, ?, 'owner', ?, ?, ?, ?)`,
        )
        .bind(userId, companyId, p.name, p.email, p.avatar_url, now),
      identityInsert(db, userId, p, now),
      ...companySeed(db, companyId, now),
    ]);
  }

  await db
    .prepare(
      `UPDATE users SET last_login_at = ?,
              email = COALESCE(email, ?), avatar_url = COALESCE(avatar_url, ?)
        WHERE id = ?`,
    )
    .bind(now, p.email, p.avatar_url, userId)
    .run();
  return userId;
}
