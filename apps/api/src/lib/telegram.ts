import { DISPLAY_TIME_ZONE } from '@netwatch/shared';
import type { DeviceType } from '@netwatch/shared';
import { sha256Hex } from './crypto';
import { formatDuration, formatLocalTime } from './time';

export interface TelegramResult {
  ok: boolean;
  skipped?: boolean;
  error?: string;
}

let botCache: { token: string; username: string } | undefined;

/**
 * The bot's @username for the Login Widget: TELEGRAM_BOT_USERNAME if set, otherwise looked up
 * once from the token with getMe and cached per isolate. null when there is no usable token.
 */
export async function botUsername(
  env: Pick<Env, 'TELEGRAM_BOT_TOKEN' | 'TELEGRAM_BOT_USERNAME'>,
): Promise<string | null> {
  const configured = env.TELEGRAM_BOT_USERNAME?.trim().replace(/^@/, '');
  if (configured) return configured;
  const token = env.TELEGRAM_BOT_TOKEN;
  if (!token) return null;
  if (botCache?.token === token) return botCache.username;
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/getMe`);
    const body: { ok?: boolean; result?: { username?: string } } = await res.json();
    const username = body.ok ? body.result?.username : undefined;
    if (!username) {
      console.warn(`telegram getMe failed: HTTP ${res.status}`);
      return null;
    }
    botCache = { token, username };
    return username;
  } catch {
    console.warn('telegram getMe failed: network error');
    return null;
  }
}

/** The secret Telegram sends with each webhook call; derived from the bot token, so nothing to configure. */
export const webhookSecret = (token: string) => sha256Hex(`oneping-telegram-webhook:${token}`);

let webhookSetFor: string | undefined;

/**
 * Points the bot's webhook at this Worker (once per isolate) so groups can be linked with
 * "/connect <code>". Only over https: a local dev server must never take over the live bot.
 */
export async function ensureWebhook(
  env: Pick<Env, 'TELEGRAM_BOT_TOKEN' | 'APP_URL'>,
): Promise<boolean> {
  const token = env.TELEGRAM_BOT_TOKEN;
  if (!token || !env.APP_URL?.startsWith('https://')) return false;
  const url = `${env.APP_URL.replace(/\/+$/, '')}/api/telegram/webhook`;
  if (webhookSetFor === `${token}|${url}`) return true;
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/setWebhook`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        url,
        secret_token: await webhookSecret(token),
        allowed_updates: ['message', 'channel_post'],
      }),
    });
    if (!res.ok) {
      await failure(res);
      return false;
    }
    webhookSetFor = `${token}|${url}`;
    return true;
  } catch {
    console.warn('telegram setWebhook failed: network error');
    return false;
  }
}

/** Reads Telegram's error description; never includes the token. */
async function failure(res: Response): Promise<TelegramResult> {
  let description = `HTTP ${res.status}`;
  try {
    const body: { description?: string } = await res.json();
    if (body.description) description = body.description;
  } catch {
    // keep HTTP status
  }
  console.warn(`telegram send failed: ${description}`);
  return { ok: false, error: description };
}

/** Sends a file (the daily PDF) with a caption of up to 1024 characters. */
export async function sendTelegramDocument(
  env: Pick<Env, 'TELEGRAM_BOT_TOKEN'>,
  chatId: string | null,
  file: { name: string; type: string; bytes: Uint8Array },
  caption: string,
  threadId?: number | null,
): Promise<TelegramResult> {
  if (!env.TELEGRAM_BOT_TOKEN || !chatId) return { ok: false, skipped: true };
  const form = new FormData();
  form.append('chat_id', chatId);
  if (threadId) form.append('message_thread_id', String(threadId));
  form.append('caption', caption.slice(0, 1024));
  form.append('document', new Blob([file.bytes], { type: file.type }), file.name);
  try {
    const res = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendDocument`, {
      method: 'POST',
      body: form,
    });
    return res.ok ? { ok: true } : await failure(res);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'network error';
    console.warn(`telegram send failed: ${message}`);
    return { ok: false, error: message };
  }
}

/** Sends a plain-text message (to a forum topic when `threadId` is set). Never logs or returns the bot token. */
export async function sendTelegram(
  env: Pick<Env, 'TELEGRAM_BOT_TOKEN'>,
  chatId: string | null,
  text: string,
  threadId?: number | null,
): Promise<TelegramResult> {
  if (!env.TELEGRAM_BOT_TOKEN || !chatId) return { ok: false, skipped: true };
  try {
    const res = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        disable_web_page_preview: true,
        ...(threadId ? { message_thread_id: threadId } : {}),
      }),
    });
    return res.ok ? { ok: true } : await failure(res);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'network error';
    console.warn(`telegram send failed: ${message}`);
    return { ok: false, error: message };
  }
}

/**
 * Sends to a group's topic, or to the group itself when that topic was deleted or closed, so the
 * message still arrives. Other errors are returned as they are.
 */
export async function withTopicFallback(
  threadId: number | null,
  send: (threadId: number | null) => Promise<TelegramResult>,
): Promise<TelegramResult> {
  const result = await send(threadId);
  if (result.ok || !threadId || !/thread|topic/i.test(result.error ?? '')) return result;
  return send(null);
}

/** Sends to the site's alert log: its topic when it has one, else the group. */
export const sendSiteAlert = (
  env: Pick<Env, 'TELEGRAM_BOT_TOKEN'>,
  site: { telegram_chat_id: string | null; telegram_thread_id: number | null },
  text: string,
) =>
  withTopicFallback(site.telegram_thread_id, (thread) =>
    sendTelegram(env, site.telegram_chat_id, text, thread),
  );

/** Sends the daily PDF to the site's report chat: its topic when it has one, else the group. */
export const sendSiteReport = (
  env: Pick<Env, 'TELEGRAM_BOT_TOKEN'>,
  site: { telegram_report_chat_id: string | null; telegram_report_thread_id: number | null },
  report: { fileName: string; pdf: Uint8Array; caption: string },
) =>
  withTopicFallback(site.telegram_report_thread_id, (thread) =>
    sendTelegramDocument(
      env,
      site.telegram_report_chat_id,
      { name: report.fileName, type: 'application/pdf', bytes: report.pdf },
      report.caption,
      thread,
    ),
  );

interface DeviceInfo {
  name: string;
  type: DeviceType;
  ip: string;
}

/**
 * Group messages follow OneRental's style: the site name on top, then one line in Khmer
 * (with the emoji) and the same line in English, details joined by " · ".
 */
export function groupMessage(site: string, km: string, en: string): string {
  return `🏢 ${site}
${km}
${en}`;
}

export function deviceDownMessage(site: string, d: DeviceInfo, occurredAt: number): string {
  const time = `${formatLocalTime(occurredAt)} (${DISPLAY_TIME_ZONE})`;
  return groupMessage(
    site,
    `🔴 ${d.name} (${d.type}) បានដាច់ · ${d.ip} · ${time}`,
    `${d.name} (${d.type}) is DOWN · ${d.ip} · ${time}`,
  );
}

/** Some pings failed but the device answers again (agents 0.1.11+). */
export function deviceUnstableMessage(site: string, d: DeviceInfo, occurredAt: number): string {
  const time = `${formatLocalTime(occurredAt)} (${DISPLAY_TIME_ZONE})`;
  return groupMessage(
    site,
    `🟡 ${d.name} (${d.type}) មិនស្ថិរភាព (ping បាត់ខ្លះ) · ${d.ip} · ${time}`,
    `${d.name} (${d.type}) is UNSTABLE (some pings lost) · ${d.ip} · ${time}`,
  );
}

export function deviceUpMessage(site: string, d: DeviceInfo, downtimeSec: number | null): string {
  const took = downtimeSec == null ? null : formatDuration(downtimeSec);
  return groupMessage(
    site,
    `🟢 ${d.name} (${d.type}) ដំណើរការវិញ · ${d.ip}${took ? ` · ដាច់អស់ ${took}` : ''}`,
    `${d.name} (${d.type}) is back UP · ${d.ip}${took ? ` · down for ${took}` : ''}`,
  );
}

export function siteOfflineMessage(site: string): string {
  return groupMessage(
    site,
    '🔴 ទីតាំងនេះដាច់ · Agent មិនបានឆ្លើយតបលើស 3 នាទី — អ៊ីនធឺណិត ឬកុំព្យូទ័រ Agent អាចបានបិទ។',
    'Site OFFLINE · no heartbeat from the agent for 3+ min — the internet or the agent PC may be down.',
  );
}

export function siteOnlineMessage(site: string): string {
  return groupMessage(
    site,
    '🟢 ទីតាំងនេះភ្ជាប់វិញ · Agent កំពុងរាយការណ៍ម្ដងទៀត។',
    'Site back ONLINE · the agent is reporting again.',
  );
}

export function testMessage(site: string): string {
  return groupMessage(
    site,
    '✅ សារសាកល្បងពី OnePing · ការជូនដំណឹងតាម Telegram សម្រាប់ទីតាំងនេះដំណើរការហើយ។',
    'OnePing test message · Telegram alerts for this site are working.',
  );
}
