import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { telegramDisconnectRequestSchema } from '@netwatch/shared';
import type { TelegramGroupKind, TelegramLinkInfo } from '@netwatch/shared';
import { notFound, readJson } from '../lib/http';
import type { AppEnv, SiteRow } from '../types';
import { bytesToBase64Url, randomBytes, timingSafeEqualStr } from '../lib/crypto';
import { botUsername, ensureWebhook, sendTelegram, webhookSecret } from '../lib/telegram';

/** 72 random bits, base64url: what a group sends as "/connect <code>". */
export const newLinkCode = () => bytesToBase64Url(randomBytes(9));

const COLUMNS: Record<TelegramGroupKind, { chat: string; title: string }> = {
  alerts: { chat: 'telegram_chat_id', title: 'telegram_chat_title' },
  report: { chat: 'telegram_report_chat_id', title: 'telegram_report_chat_title' },
};

async function getSite(db: D1Database, companyId: string, id: string): Promise<SiteRow> {
  const site = await db
    .prepare('SELECT * FROM sites WHERE id = ? AND company_id = ?')
    .bind(id, companyId)
    .first<SiteRow>();
  if (!site) return notFound('Site');
  return site;
}

// ---------- Dashboard (mounted under /api/admin) ----------

export const telegramLinkRoutes = new Hono<AppEnv>();

telegramLinkRoutes.get('/sites/:id/telegram', async (c) => {
  const companyId = c.get('user').company_id;
  let site = await getSite(c.env.DB, companyId, c.req.param('id'));
  if (!site.telegram_link_code) {
    await c.env.DB.prepare(
      'UPDATE sites SET telegram_link_code = ? WHERE id = ? AND telegram_link_code IS NULL',
    )
      .bind(newLinkCode(), site.id)
      .run();
    site = await getSite(c.env.DB, companyId, site.id);
  }
  const info: TelegramLinkInfo = {
    code: site.telegram_link_code ?? '',
    bot_username: await botUsername(c.env),
    webhook_ready: await ensureWebhook(c.env),
    alerts: { connected: !!site.telegram_chat_id, title: site.telegram_chat_title },
    report: { connected: !!site.telegram_report_chat_id, title: site.telegram_report_chat_title },
  };
  return c.json(info);
});

telegramLinkRoutes.post('/sites/:id/telegram/disconnect', async (c) => {
  const { kind } = await readJson(c, telegramDisconnectRequestSchema);
  const site = await getSite(c.env.DB, c.get('user').company_id, c.req.param('id'));
  const col = COLUMNS[kind];
  // A new code too, so the old one cannot link a group again without someone copying it.
  await c.env.DB.prepare(
    `UPDATE sites SET ${col.chat} = NULL, ${col.title} = NULL, telegram_link_code = ?,
            config_version = config_version + 1
      WHERE id = ?`,
  )
    .bind(newLinkCode(), site.id)
    .run();
  return c.json({ ok: true });
});

// ---------- Bot webhook (mounted at /api/telegram) ----------

interface TgChat {
  id: number;
  type: 'private' | 'group' | 'supergroup' | 'channel';
  title?: string;
}
interface TgMessage {
  chat: TgChat;
  text?: string;
  migrate_to_chat_id?: number;
}
interface TgUpdate {
  message?: TgMessage;
  channel_post?: TgMessage;
}

const COMMAND = /^\/(connect|report)(?:@\w+)?\s+([A-Za-z0-9_-]{8,64})$/;

export const telegramWebhook = new Hono<AppEnv>();

telegramWebhook.post('/webhook', async (c) => {
  const token = c.env.TELEGRAM_BOT_TOKEN;
  const given = c.req.header('X-Telegram-Bot-Api-Secret-Token') ?? '';
  if (!token || !timingSafeEqualStr(given, await webhookSecret(token))) {
    throw new HTTPException(401, { message: 'Unauthorized' });
  }
  const update = await c.req.json<TgUpdate>().catch(() => null);
  const msg = update?.message ?? update?.channel_post;
  if (!msg) return c.json({ ok: true });
  const db = c.env.DB;
  const chatId = String(msg.chat.id);

  // A group upgraded to a supergroup gets a new id; follow it so messages keep arriving.
  if (msg.migrate_to_chat_id) {
    const next = String(msg.migrate_to_chat_id);
    await db.batch([
      db
        .prepare('UPDATE sites SET telegram_chat_id = ? WHERE telegram_chat_id = ?')
        .bind(next, chatId),
      db
        .prepare('UPDATE sites SET telegram_report_chat_id = ? WHERE telegram_report_chat_id = ?')
        .bind(next, chatId),
    ]);
    return c.json({ ok: true });
  }

  const text = msg.text?.trim() ?? '';
  if (msg.chat.type === 'private') {
    if (text.startsWith('/')) {
      await sendTelegram(
        c.env,
        chatId,
        'សូមបន្ថែម bot នេះទៅក្នុងក្រុម Telegram រួចផ្ញើពាក្យបញ្ជាពី OnePing (ទីតាំង → Settings) នៅក្នុងក្រុមនោះ។\n' +
          'Add this bot to a Telegram group, then send the command from OnePing (site → Settings) in that group.',
      );
    }
    return c.json({ ok: true });
  }

  const match = COMMAND.exec(text);
  if (!match) return c.json({ ok: true }); // ignore ordinary group chatter
  const kind: TelegramGroupKind = match[1] === 'report' ? 'report' : 'alerts';
  const col = COLUMNS[kind];
  const site = await db
    .prepare(
      `UPDATE sites SET ${col.chat} = ?, ${col.title} = ?, config_version = config_version + 1
        WHERE telegram_link_code = ? RETURNING name, report_time`,
    )
    .bind(chatId, msg.chat.title ?? null, match[2])
    .first<{ name: string; report_time: string }>();

  const reply = !site
    ? 'លេខកូដនេះមិនត្រឹមត្រូវទេ។\nThis code is not valid. Copy it again from the site’s Settings in OnePing.'
    : kind === 'alerts'
      ? `🏢 ${site.name}\n✅ ក្រុមនេះនឹងទទួលការជូនដំណឹង ដាច់ / ដំណើរការវិញ។\nThis group will now get DOWN / UP alerts.`
      : `🏢 ${site.name}\n📊 ក្រុមនេះនឹងទទួលរបាយការណ៍ប្រចាំថ្ងៃ (PDF) ម៉ោង ${site.report_time}។\nThis group will now get the daily PDF report at ${site.report_time}.`;
  await sendTelegram(c.env, chatId, reply);
  return c.json({ ok: true });
});
