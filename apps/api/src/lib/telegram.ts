import { DISPLAY_TIME_ZONE } from '@netwatch/shared';
import type { DeviceType } from '@netwatch/shared';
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
): Promise<TelegramResult> {
  if (!env.TELEGRAM_BOT_TOKEN || !chatId) return { ok: false, skipped: true };
  const form = new FormData();
  form.append('chat_id', chatId);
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

/** Sends a plain-text message. Never logs or returns the bot token. */
export async function sendTelegram(
  env: Pick<Env, 'TELEGRAM_BOT_TOKEN'>,
  chatId: string | null,
  text: string,
): Promise<TelegramResult> {
  if (!env.TELEGRAM_BOT_TOKEN || !chatId) return { ok: false, skipped: true };
  try {
    const res = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
    });
    return res.ok ? { ok: true } : await failure(res);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'network error';
    console.warn(`telegram send failed: ${message}`);
    return { ok: false, error: message };
  }
}

interface DeviceInfo {
  name: string;
  type: DeviceType;
  ip: string;
}

export function deviceDownMessage(site: string, d: DeviceInfo, occurredAt: number): string {
  return [
    '🔴 DEVICE DOWN',
    `Site: ${site}`,
    `Device: ${d.name} (${d.type})`,
    `IP: ${d.ip}`,
    `Time: ${formatLocalTime(occurredAt)} (${DISPLAY_TIME_ZONE})`,
  ].join('\n');
}

export function deviceUpMessage(site: string, d: DeviceInfo, downtimeSec: number | null): string {
  return [
    '🟢 DEVICE RECOVERED',
    `Site: ${site}`,
    `Device: ${d.name} (${d.type}) — IP ${d.ip}`,
    `Downtime: ${downtimeSec == null ? 'unknown' : formatDuration(downtimeSec)}`,
  ].join('\n');
}

export function siteOfflineMessage(site: string): string {
  return `🔴 SITE OFFLINE — ${site}  (no heartbeat for 3+ min)`;
}

export function siteOnlineMessage(site: string): string {
  return `🟢 SITE ONLINE — ${site}`;
}

export function testMessage(site: string): string {
  return `✅ OnePing test message\nSite: ${site}\nTelegram alerts for this site are working.`;
}
