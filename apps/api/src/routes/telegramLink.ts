import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { telegramDisconnectRequestSchema } from '@netwatch/shared';
import type { TelegramGroupKind, TelegramLinkInfo, TelegramTopicInfo } from '@netwatch/shared';
import { notFound, readJson } from '../lib/http';
import type { AppEnv, SiteRow } from '../types';
import { bytesToBase64Url, randomBytes, timingSafeEqualStr } from '../lib/crypto';
import { botUsername, ensureWebhook, sendTelegram, webhookSecret } from '../lib/telegram';

/** 72 random bits, base64url: what a group sends as "/connect <code>". */
export const newLinkCode = () => bytesToBase64Url(randomBytes(9));

const COLUMNS: Record<TelegramGroupKind, { chat: string; title: string; thread: string }> = {
  alerts: {
    chat: 'telegram_chat_id',
    title: 'telegram_chat_title',
    thread: 'telegram_thread_id',
  },
  report: {
    chat: 'telegram_report_chat_id',
    title: 'telegram_report_chat_title',
    thread: 'telegram_report_thread_id',
  },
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
    topics: (
      await c.env.DB.prepare(
        `SELECT device_type, chat_title, topic_name FROM telegram_topics
          WHERE site_id = ? ORDER BY device_type`,
      )
        .bind(site.id)
        .all<TelegramTopicInfo>()
    ).results,
  };
  return c.json(info);
});

telegramLinkRoutes.post('/sites/:id/telegram/disconnect', async (c) => {
  const { kind } = await readJson(c, telegramDisconnectRequestSchema);
  const site = await getSite(c.env.DB, c.get('user').company_id, c.req.param('id'));
  const col = COLUMNS[kind];
  // A new code too, so the old one cannot link a group again without someone copying it.
  await c.env.DB.prepare(
    `UPDATE sites SET ${col.chat} = NULL, ${col.title} = NULL, ${col.thread} = NULL, telegram_link_code = ?,
            config_version = config_version + 1
      WHERE id = ?`,
  )
    .bind(newLinkCode(), site.id)
    .run();
  return c.json({ ok: true });
});

telegramLinkRoutes.delete('/sites/:id/telegram/topics/:type', async (c) => {
  const site = await getSite(c.env.DB, c.get('user').company_id, c.req.param('id'));
  await c.env.DB.prepare('DELETE FROM telegram_topics WHERE site_id = ? AND device_type = ?')
    .bind(site.id, c.req.param('type'))
    .run();
  return c.body(null, 204);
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
  /** Set on messages inside a forum topic. */
  message_thread_id?: number;
  is_topic_message?: boolean;
  /** In a topic, the topic's first service message (it carries the topic name). */
  reply_to_message?: { forum_topic_created?: { name?: string } };
}
interface TgUpdate {
  message?: TgMessage;
  channel_post?: TgMessage;
}

/** The forum topic a message was sent in; undefined in General and in groups without topics. */
const topicOf = (msg: TgMessage) => (msg.is_topic_message ? msg.message_thread_id : undefined);

/** "/connect <code>" or "/report <code>", in a group or inside one of its topics. */
const COMMAND = /^\/(connect|report)(?:@\w+)?\s+([A-Za-z0-9_-]{8,64})$/;
/** "/topic <code> <device type>", sent inside a forum topic. */
const TOPIC_COMMAND = /^\/topic(?:@\w+)?\s+([A-Za-z0-9_-]{8,64})\s+(.{1,40})$/;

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
      db.prepare('UPDATE telegram_topics SET chat_id = ? WHERE chat_id = ?').bind(next, chatId),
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

  const topic = TOPIC_COMMAND.exec(text);
  if (topic) {
    await linkTopic(c.env, msg, topic[1] ?? '', (topic[2] ?? '').trim());
    return c.json({ ok: true });
  }

  const match = COMMAND.exec(text);
  if (!match) return c.json({ ok: true }); // ignore ordinary group chatter
  const kind: TelegramGroupKind = match[1] === 'report' ? 'report' : 'alerts';
  const col = COLUMNS[kind];
  const threadId = topicOf(msg);
  // The topic is kept in the title ("Hotel IT → # Alerts"), so the dashboard shows where it goes.
  const topicName = msg.reply_to_message?.forum_topic_created?.name;
  const title = threadId
    ? `${msg.chat.title ?? chatId} → ${topicName ? `# ${topicName}` : 'Topic'}`
    : (msg.chat.title ?? null);
  const site = await db
    .prepare(
      `UPDATE sites SET ${col.chat} = ?, ${col.title} = ?, ${col.thread} = ?,
              config_version = config_version + 1
        WHERE telegram_link_code = ? RETURNING name, report_time`,
    )
    .bind(chatId, title, threadId ?? null, match[2])
    .first<{ name: string; report_time: string }>();

  const km = threadId ? 'Topic' : 'ក្រុម';
  const en = threadId ? 'topic' : 'group';
  const reply = !site
    ? 'លេខកូដនេះមិនត្រឹមត្រូវទេ។\nThis code is not valid. Copy it again from the site’s Settings in OnePing.'
    : kind === 'alerts'
      ? `🏢 ${site.name}\n✅ ${km}នេះនឹងទទួលការជូនដំណឹង ដាច់ / ដំណើរការវិញ។\nThis ${en} will now get DOWN / UP alerts.`
      : `🏢 ${site.name}\n📊 ${km}នេះនឹងទទួលរបាយការណ៍ប្រចាំថ្ងៃ (PDF) ម៉ោង ${site.report_time}។\nThis ${en} will now get the daily PDF report at ${site.report_time}.`;
  await sendTelegram(c.env, chatId, reply, threadId);
  return c.json({ ok: true });
});

/** Links a forum topic to one device type of the site whose code is given. */
async function linkTopic(env: Env, msg: TgMessage, code: string, typeName: string) {
  const db = env.DB;
  const chatId = String(msg.chat.id);
  const threadId = topicOf(msg);
  const reply = (text: string) => sendTelegram(env, chatId, text, threadId);
  const site = await db
    .prepare('SELECT id, company_id, name FROM sites WHERE telegram_link_code = ?')
    .bind(code)
    .first<{ id: string; company_id: string; name: string }>();
  if (!site) {
    await reply(
      'លេខកូដនេះមិនត្រឹមត្រូវទេ។\nThis code is not valid. Copy it again from the site’s Settings in OnePing.',
    );
    return;
  }
  if (!threadId) {
    await reply(
      `🏢 ${site.name}\nសូមផ្ញើពាក្យបញ្ជានេះនៅក្នុង Topic (មិនមែន General)។\nSend this command inside a topic (not General).`,
    );
    return;
  }
  const { results: types } = await db
    .prepare('SELECT name FROM device_types WHERE company_id = ? ORDER BY name')
    .bind(site.company_id)
    .all<{ name: string }>();
  const type = types.find((t) => t.name.toLowerCase() === typeName.toLowerCase());
  if (!type) {
    const list = types.map((t) => t.name).join(', ');
    await reply(
      `🏢 ${site.name}\nរកមិនឃើញប្រភេទ "${typeName}" ទេ។ ប្រភេទដែលមាន៖ ${list}\nNo device type "${typeName}". Types: ${list}`,
    );
    return;
  }
  await db
    .prepare(
      `INSERT INTO telegram_topics (site_id, device_type, chat_id, thread_id, chat_title, topic_name, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
       ON CONFLICT (site_id, device_type) DO UPDATE SET
         chat_id = excluded.chat_id, thread_id = excluded.thread_id,
         chat_title = excluded.chat_title, topic_name = excluded.topic_name`,
    )
    .bind(
      site.id,
      type.name,
      chatId,
      threadId,
      msg.chat.title ?? null,
      msg.reply_to_message?.forum_topic_created?.name ?? null,
      Date.now(),
    )
    .run();
  await reply(
    `🏢 ${site.name}\n✅ Topic នេះនឹងទទួលការជូនដំណឹងរបស់ឧបករណ៍ប្រភេទ ${type.name}។\nThis topic will now get the ${type.name} device alerts.`,
  );
}
