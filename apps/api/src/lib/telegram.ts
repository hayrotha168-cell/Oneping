import { DISPLAY_TIME_ZONE } from '@netwatch/shared';
import type { DeviceType } from '@netwatch/shared';
import { formatDuration, formatLocalTime } from './time';

export interface TelegramResult {
  ok: boolean;
  skipped?: boolean;
  error?: string;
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
    if (res.ok) return { ok: true };
    let description = `HTTP ${res.status}`;
    try {
      const body: { description?: string } = await res.json();
      if (body.description) description = body.description;
    } catch {
      // keep HTTP status
    }
    console.warn(`telegram send failed: ${description}`);
    return { ok: false, error: description };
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
  return `✅ NetWatch test message\nSite: ${site}\nTelegram alerts for this site are working.`;
}
