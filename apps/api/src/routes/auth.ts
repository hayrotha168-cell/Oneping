import { Hono } from 'hono';
import type { Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { HTTPException } from 'hono/http-exception';
import { devLoginSchema } from '@netwatch/shared';
import type { AuthProviders, InviteInfo } from '@netwatch/shared';
import { endSession, startSession } from '../lib/auth';
import { INVITE_COOKIE, SignInError, completeSignIn, findValidInvite } from '../lib/identity';
import { readJson } from '../lib/http';
import {
  exchangeGoogleCode,
  googleAuthUrl,
  pkceChallenge,
  randomToken,
  verifyTelegramLogin,
} from '../lib/oauth';
import type { ExternalProfile } from '../lib/oauth';
import type { AppEnv } from '../types';

export const authRoutes = new Hono<AppEnv>();

const OAUTH_COOKIE = 'nw_oauth';
const cookieOpts = {
  httpOnly: true,
  secure: true,
  sameSite: 'Lax',
  path: '/api/auth',
  maxAge: 600,
} as const;

const appUrl = (env: Env) => env.APP_URL.replace(/\/$/, '');
const googleEnabled = (env: Env) => Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
const telegramEnabled = (env: Env) => Boolean(env.TELEGRAM_BOT_USERNAME && env.TELEGRAM_BOT_TOKEN);
const googleRedirectUri = (env: Env) => `${appUrl(env)}/api/auth/google/callback`;

/** Signs in (or links) and sends the browser back to the dashboard; errors go to /login. */
async function finish(c: Context<AppEnv>, load: () => Promise<ExternalProfile>) {
  const base = appUrl(c.env);
  try {
    // Errors while verifying the provider's answer are about the sign-in and safe to show.
    const profile = await load().catch((err: unknown) => {
      throw err instanceof SignInError ? err : new SignInError(String((err as Error).message));
    });
    const userId = await completeSignIn(c, profile);
    await startSession(c, userId);
    return c.redirect(`${base}/`, 302);
  } catch (err) {
    const message = err instanceof SignInError ? err.message : 'Sign-in failed, please try again';
    console.warn('sign-in failed:', err instanceof Error ? err.message : err);
    return c.redirect(`${base}/login?error=${encodeURIComponent(message)}`, 302);
  }
}

authRoutes.get('/providers', (c) =>
  c.json<AuthProviders>({
    google: googleEnabled(c.env),
    telegram: telegramEnabled(c.env) ? c.env.TELEGRAM_BOT_USERNAME : null,
    dev: c.env.DEV_LOGIN === '1',
  }),
);

// ---------- Google (OAuth 2 authorization code + PKCE) ----------

authRoutes.get('/google/start', async (c) => {
  if (!googleEnabled(c.env)) throw new HTTPException(404, { message: 'Google sign-in is off' });
  const state = randomToken(16);
  const verifier = randomToken(32);
  setCookie(c, OAUTH_COOKIE, `${state}.${verifier}`, cookieOpts);
  return c.redirect(
    googleAuthUrl({
      clientId: c.env.GOOGLE_CLIENT_ID,
      redirectUri: googleRedirectUri(c.env),
      state,
      challenge: await pkceChallenge(verifier),
    }),
    302,
  );
});

authRoutes.get('/google/callback', (c) => {
  const saved = getCookie(c, OAUTH_COOKIE) ?? '';
  deleteCookie(c, OAUTH_COOKIE, { path: '/api/auth', secure: true });
  return finish(c, async () => {
    if (!googleEnabled(c.env)) throw new SignInError('Google sign-in is off');
    const { code, state, error } = c.req.query();
    if (error) throw new SignInError('Google sign-in was cancelled');
    const [savedState, verifier] = saved.split('.');
    if (!code || !state || !savedState || !verifier || state !== savedState) {
      throw new SignInError('Google sign-in expired, please try again');
    }
    return exchangeGoogleCode({
      code,
      verifier,
      clientId: c.env.GOOGLE_CLIENT_ID,
      clientSecret: c.env.GOOGLE_CLIENT_SECRET ?? '',
      redirectUri: googleRedirectUri(c.env),
      now: Date.now(),
    });
  });
});

// ---------- Telegram Login Widget (redirect mode: data arrives as query parameters) ----------

const TELEGRAM_FIELDS = ['id', 'first_name', 'last_name', 'username', 'photo_url', 'auth_date'];

authRoutes.get('/telegram/callback', (c) =>
  finish(c, async () => {
    if (!telegramEnabled(c.env)) throw new SignInError('Telegram sign-in is off');
    const q = c.req.query();
    const params: Record<string, string> = {};
    for (const k of [...TELEGRAM_FIELDS, 'hash']) {
      const v = q[k];
      if (v !== undefined) params[k] = v;
    }
    return verifyTelegramLogin(params, c.env.TELEGRAM_BOT_TOKEN, Date.now());
  }),
);

// ---------- Invites ----------

authRoutes.get('/invites/:token', async (c) => {
  const invite = await findValidInvite(c.env.DB, c.req.param('token'), Date.now());
  if (!invite)
    throw new HTTPException(404, { message: 'This invite link has expired or was used' });
  return c.json<InviteInfo>({
    company_name: invite.company_name,
    role: invite.role,
    expires_at: invite.expires_at,
  });
});

/** Remembers the invite for the next sign-in (the provider redirect loses the page state). */
authRoutes.post('/invites/:token/use', async (c) => {
  const token = c.req.param('token');
  if (!(await findValidInvite(c.env.DB, token, Date.now()))) {
    throw new HTTPException(404, { message: 'This invite link has expired or was used' });
  }
  setCookie(c, INVITE_COOKIE, token, { ...cookieOpts, maxAge: 3600 });
  return c.json({ ok: true });
});

// ---------- Local development ----------

authRoutes.post('/dev', async (c) => {
  if (c.env.DEV_LOGIN !== '1') throw new HTTPException(404, { message: 'Not found' });
  const body = await readJson(c, devLoginSchema);
  const email = body.email.toLowerCase();
  try {
    const userId = await completeSignIn(c, {
      provider: 'dev',
      subject: email,
      name: body.name,
      email,
      username: null,
      avatar_url: null,
    });
    await startSession(c, userId);
  } catch (err) {
    if (err instanceof SignInError) throw new HTTPException(409, { message: err.message });
    throw err;
  }
  return c.json({ ok: true });
});

authRoutes.post('/logout', (c) => {
  endSession(c);
  return c.json({ ok: true });
});
