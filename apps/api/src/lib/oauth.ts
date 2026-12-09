// Verification of Google (OpenID Connect) and Telegram Login Widget sign-ins.
import { bytesToBase64Url as base64url, timingSafeEqualStr } from './crypto';

export interface ExternalProfile {
  provider: 'google' | 'telegram' | 'dev';
  subject: string;
  name: string;
  email: string | null;
  username: string | null;
  avatar_url: string | null;
}

const enc = new TextEncoder();

function hex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function randomToken(bytes = 32): string {
  return base64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

// ---------------- Google ----------------

export const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';

export async function pkceChallenge(verifier: string): Promise<string> {
  return base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(verifier))));
}

export function googleAuthUrl(opts: {
  clientId: string;
  redirectUri: string;
  state: string;
  challenge: string;
}): string {
  const p = new URLSearchParams({
    client_id: opts.clientId,
    redirect_uri: opts.redirectUri,
    response_type: 'code',
    scope: 'openid email profile',
    state: opts.state,
    code_challenge: opts.challenge,
    code_challenge_method: 'S256',
    prompt: 'select_account',
  });
  return `${GOOGLE_AUTH_URL}?${p}`;
}

interface GoogleIdClaims {
  iss?: string;
  aud?: string;
  exp?: number;
  sub?: string;
  email?: string;
  email_verified?: boolean;
  name?: string;
  picture?: string;
}

/**
 * Exchanges the code for tokens and reads the ID token. The token comes straight from Google's
 * token endpoint over TLS, so (per OIDC Core 3.1.3.7) its claims are checked but its signature is not.
 */
export async function exchangeGoogleCode(opts: {
  code: string;
  verifier: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  now: number;
}): Promise<ExternalProfile> {
  const res = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code: opts.code,
      code_verifier: opts.verifier,
      client_id: opts.clientId,
      client_secret: opts.clientSecret,
      redirect_uri: opts.redirectUri,
      grant_type: 'authorization_code',
    }),
  });
  if (!res.ok) throw new Error(`Google token exchange failed (HTTP ${res.status})`);
  const { id_token } = (await res.json()) as { id_token?: string };
  const payload = id_token?.split('.')[1];
  if (!payload) throw new Error('Google returned no ID token');
  const claims = JSON.parse(
    new TextDecoder().decode(
      Uint8Array.from(atob(payload.replace(/-/g, '+').replace(/_/g, '/')), (ch) =>
        ch.charCodeAt(0),
      ),
    ),
  ) as GoogleIdClaims;

  const issOk =
    claims.iss === 'https://accounts.google.com' || claims.iss === 'accounts.google.com';
  if (!issOk || claims.aud !== opts.clientId || !claims.sub) {
    throw new Error('Google ID token is not for this app');
  }
  if (!claims.exp || claims.exp * 1000 < opts.now) throw new Error('Google ID token expired');
  if (!claims.email || claims.email_verified !== true) {
    throw new Error('Your Google email address is not verified');
  }
  return {
    provider: 'google',
    subject: claims.sub,
    name: claims.name?.trim() || claims.email.split('@')[0] || 'User',
    email: claims.email.toLowerCase(),
    username: null,
    avatar_url: claims.picture ?? null,
  };
}

// ---------------- Telegram ----------------

/** Telegram logins older than this are refused (replay protection). */
export const TELEGRAM_MAX_AGE_SEC = 3600;

/** HMAC-SHA256 (hex) of the sorted "key=value" lines, keyed with SHA-256(bot token). */
export async function telegramHash(fields: Record<string, string>, botToken: string) {
  const dataCheck = Object.keys(fields)
    .sort()
    .map((k) => `${k}=${fields[k]}`)
    .join('\n');
  const secret = await crypto.subtle.digest('SHA-256', enc.encode(botToken));
  const key = await crypto.subtle.importKey(
    'raw',
    secret,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return hex(await crypto.subtle.sign('HMAC', key, enc.encode(dataCheck)));
}

/**
 * Checks a Telegram Login Widget payload: HMAC-SHA256 of the sorted "key=value" lines,
 * keyed with SHA-256(bot token). https://core.telegram.org/widgets/login#checking-authorization
 */
export async function verifyTelegramLogin(
  params: Record<string, string>,
  botToken: string,
  now: number,
): Promise<ExternalProfile> {
  const { hash, ...fields } = params;
  if (!hash || !fields.id || !fields.auth_date) throw new Error('Incomplete Telegram login');
  const expected = await telegramHash(fields, botToken);
  if (!timingSafeEqualStr(expected, hash.toLowerCase())) {
    throw new Error('Telegram login could not be verified');
  }
  const age = now / 1000 - Number(fields.auth_date);
  if (!Number.isFinite(age) || age > TELEGRAM_MAX_AGE_SEC) {
    throw new Error('Telegram login expired, please try again');
  }
  const name = [fields.first_name, fields.last_name].filter(Boolean).join(' ').trim();
  return {
    provider: 'telegram',
    subject: fields.id,
    name: name || fields.username || `Telegram user ${fields.id}`,
    email: null,
    username: fields.username ?? null,
    avatar_url: fields.photo_url ?? null,
  };
}
