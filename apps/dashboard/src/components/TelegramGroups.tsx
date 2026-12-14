import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import type {
  Site,
  TelegramGroupInfo,
  TelegramGroupKind,
  TelegramLinkInfo,
} from '@netwatch/shared';
import { useDeviceTypes } from './DeviceSettings';
import { api, errorMessage } from '../lib/api';
import { Alert, Button, Card, ConfirmModal, cx } from './ui';
import { t } from '../lib/i18n';

const GROUPS: {
  kind: TelegramGroupKind;
  title: string;
  command: string;
  hint: (site: Site) => string;
}[] = [
  {
    kind: 'alerts',
    title: 'Alert log group',
    command: '/connect',
    hint: () => t('DOWN / UP alerts and site offline / online messages.'),
  },
  {
    kind: 'report',
    title: 'Report group',
    command: '/report',
    hint: (site) => t('The daily PDF report at {time} (Phnom Penh).', { time: site.report_time }),
  },
];

/**
 * Links the site's two Telegram groups from inside Telegram, like RoomRental: add the bot to the
 * group, then send "/connect <code>" (alerts) or "/report <code>" (daily report) there. Sent inside a
 * forum topic, the messages go to that topic.
 */
export function TelegramGroupsCard({ site, onChange }: { site: Site; onChange: () => void }) {
  const info = useQuery({
    queryKey: ['telegram', site.id],
    queryFn: () => api.telegramInfo(site.id),
    // While a group is waiting to be linked, look again every few seconds.
    refetchInterval: (q) =>
      q.state.data && (!q.state.data.alerts.connected || !q.state.data.report.connected)
        ? 5000
        : false,
  });
  const data = info.data;

  // Keep the site (test message, report card) in step when a group is linked from Telegram.
  useEffect(() => {
    if (!data) return;
    if (
      data.alerts.connected !== (site.telegram_chat_id !== null) ||
      data.report.connected !== (site.telegram_report_chat_id !== null)
    ) {
      onChange();
    }
  }, [data, site.telegram_chat_id, site.telegram_report_chat_id, onChange]);

  return (
    <Card className="p-5">
      <h2 className="font-mono text-xs font-semibold tracking-[0.14em] text-black uppercase">
        {t('Telegram groups')}
      </h2>
      <p className="mt-1 text-sm text-neutral-500">
        {t(
          'Messages come in Khmer and English. One group can be both the alert log and the report group.',
        )}
      </p>
      {info.isError && (
        <div className="mt-3">
          <Alert>{errorMessage(info.error)}</Alert>
        </div>
      )}
      {data && !data.webhook_ready && (
        <div className="mt-3">
          <Alert tone="info">
            {t(
              'Linking from Telegram works on the live site only (it needs https and the bot token).',
            )}
          </Alert>
        </div>
      )}
      {!data && !info.isError && <p className="mt-4 text-sm text-neutral-500">Loading…</p>}
      {data && (
        <div className="mt-4 divide-y divide-black/10 rounded-lg border border-black/10 bg-white">
          {GROUPS.map((g) => (
            <GroupRow
              key={g.kind}
              site={site}
              kind={g.kind}
              title={g.title}
              hint={g.hint(site)}
              command={`${g.command} ${data.code}`}
              bot={data.bot_username}
              group={data[g.kind]}
              chatId={g.kind === 'alerts' ? site.telegram_chat_id : site.telegram_report_chat_id}
              checking={info.isFetching}
              onCheck={() => void info.refetch()}
              onDisconnected={() => {
                void info.refetch();
                onChange();
              }}
            />
          ))}
          <TopicsSection site={site} info={data} onChange={() => void info.refetch()} />
        </div>
      )}
    </Card>
  );
}

/**
 * Forum topics: alerts of one device type go to one topic (e.g. Camera → the Camera topic).
 * Linked by sending "/topic <code> <type>" inside the topic; other types use the alert group.
 */
function TopicsSection(props: { site: Site; info: TelegramLinkInfo; onChange: () => void }) {
  const types = useDeviceTypes();
  const names = (types.data ?? []).map((dt) => dt.name);
  const [type, setType] = useState('');
  const [copied, setCopied] = useState(false);
  const chosen = type || names[0] || '';
  const command = `/topic ${props.info.code} ${chosen}`;
  const remove = useMutation({
    mutationFn: (name: string) => api.telegramTopicRemove(props.site.id, name),
    onSuccess: props.onChange,
  });
  return (
    <section className="p-4">
      <h3 className="font-medium text-black">{t('Topics by device type')}</h3>
      <p className="mt-1 text-sm text-neutral-500">
        {t(
          'In a group with Topics, each device type can go to its own topic (for example Camera → Camera). Other types and site messages go to the alert log.',
        )}
      </p>
      {props.info.topics.length > 0 && (
        <ul className="mt-3 divide-y divide-black/5 rounded-md border border-black/10">
          {props.info.topics.map((tp) => (
            <li key={tp.device_type} className="flex items-center gap-3 px-3 py-2 text-sm">
              <span className="w-28 shrink-0 truncate font-medium text-black">
                {tp.device_type}
              </span>
              <span className="min-w-0 flex-1 truncate text-neutral-600">
                → {tp.topic_name ? `# ${tp.topic_name}` : t('topic')}
                {tp.chat_title && <span className="text-neutral-400"> · {tp.chat_title}</span>}
              </span>
              <Button
                variant="ghost"
                className="text-red-600"
                disabled={remove.isPending}
                onClick={() => remove.mutate(tp.device_type)}
              >
                {t('Remove')}
              </Button>
            </li>
          ))}
        </ul>
      )}
      <ol className="mt-3 list-decimal space-y-1.5 pl-5 text-sm text-neutral-700">
        <li>{t('Open the topic in Telegram (the bot must be in that group).')}</li>
        <li>{t('Pick the device type and send this message inside the topic:')}</li>
      </ol>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <select
          value={chosen}
          aria-label={t('Device type')}
          onChange={(e) => {
            setType(e.target.value);
            setCopied(false);
          }}
          className="rounded-lg border border-black/15 bg-white px-2 py-2 text-sm"
        >
          {names.map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
        <code className="rounded-lg bg-black/[0.03] px-3 py-2 font-mono text-[15px] text-black ring-1 ring-black/10">
          {command}
        </code>
        <Button
          variant="secondary"
          disabled={!chosen}
          onClick={() => void navigator.clipboard?.writeText(command).then(() => setCopied(true))}
        >
          {copied ? t('Copied') : t('Copy')}
        </Button>
        <Button variant="ghost" onClick={props.onChange}>
          {t('Check again')}
        </Button>
      </div>
      {remove.isError && (
        <div className="mt-3">
          <Alert>{errorMessage(remove.error)}</Alert>
        </div>
      )}
    </section>
  );
}

function GroupRow(props: {
  site: Site;
  kind: TelegramGroupKind;
  title: string;
  hint: string;
  command: string;
  bot: string | null;
  group: TelegramGroupInfo;
  chatId: string | null;
  checking: boolean;
  onCheck: () => void;
  onDisconnected: () => void;
}) {
  const { group } = props;
  const [copied, setCopied] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const disconnect = useMutation({
    mutationFn: () => api.telegramDisconnect(props.site.id, props.kind),
    onSuccess: () => {
      setConfirm(false);
      props.onDisconnected();
    },
  });
  const bot = props.bot ? `@${props.bot}` : t('the OnePing bot');
  const commandRow = (
    <div className="mt-2 flex flex-wrap items-center gap-2">
      <code className="rounded-lg bg-black/[0.03] px-3 py-2 font-mono text-[15px] text-black ring-1 ring-black/10">
        {props.command}
      </code>
      <Button
        variant="secondary"
        onClick={() =>
          void navigator.clipboard?.writeText(props.command).then(() => setCopied(true))
        }
      >
        {copied ? t('Copied') : t('Copy')}
      </Button>
      <Button variant="ghost" disabled={props.checking} onClick={props.onCheck}>
        {props.checking ? t('Checking…') : t('Check again')}
      </Button>
    </div>
  );

  return (
    <section className="p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-medium text-black">{t(props.title)}</h3>
        <span
          className={cx(
            'inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 font-mono text-[11px] font-semibold uppercase',
            group.connected ? 'bg-emerald-500/10 text-emerald-700' : 'bg-black/5 text-neutral-500',
          )}
        >
          <span
            className={cx(
              'h-1.5 w-1.5 rounded-full',
              group.connected ? 'bg-emerald-500' : 'bg-neutral-400',
            )}
          />
          {group.connected ? t('Connected') : t('Not connected')}
        </span>
      </div>
      <p className="mt-1 text-sm text-neutral-500">{props.hint}</p>

      {group.connected ? (
        <>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <span className="text-sm text-neutral-700">
              {group.title ? (
                <>
                  {t('Group:')} <span className="font-medium text-black">{group.title}</span>
                </>
              ) : (
                <>
                  {t('Chat ID:')} <span className="font-mono">{props.chatId}</span>
                </>
              )}
            </span>
            <span className="flex-1" />
            <Button variant="danger" onClick={() => setConfirm(true)}>
              {t('Disconnect group')}
            </Button>
          </div>
          <details className="mt-3 text-sm text-neutral-700">
            <summary className="cursor-pointer text-neutral-500 hover:text-black">
              {t('Send to a topic or another group')}
            </summary>
            <p className="mt-2">
              {t(
                'Send this message inside the topic you want. In General, it goes back to the whole group:',
              )}
            </p>
            {commandRow}
          </details>
        </>
      ) : (
        <>
          <ol className="mt-3 list-decimal space-y-1.5 pl-5 text-sm text-neutral-700">
            <li>
              {t('Add')}{' '}
              {props.bot ? (
                <a
                  href={`https://t.me/${props.bot}?startgroup=true`}
                  target="_blank"
                  rel="noreferrer"
                  className="font-medium text-black underline decoration-black/30 hover:decoration-black"
                >
                  {bot}
                </a>
              ) : (
                bot
              )}{' '}
              {t('to your Telegram group.')}
            </li>
            <li>{t('Send this message in the group, or inside the topic you want:')}</li>
          </ol>
          {commandRow}
          <p className="mt-2 text-xs text-neutral-500">
            {t('The bot answers in the group when it is linked. This page updates by itself.')}
          </p>
        </>
      )}

      <ConfirmModal
        open={confirm}
        title={
          props.kind === 'alerts'
            ? t('Disconnect the alert log group?')
            : t('Disconnect the report group?')
        }
        message={
          (props.kind === 'alerts'
            ? t('Alerts for this site stop until a group is linked again.')
            : t('The daily report stops until a group is linked again.')) +
          ' ' +
          t('The code changes, so send the new one to link a group.')
        }
        confirmLabel={t('Disconnect')}
        busy={disconnect.isPending}
        error={disconnect.isError ? errorMessage(disconnect.error) : null}
        onConfirm={() => disconnect.mutate()}
        onClose={() => setConfirm(false)}
      />
    </section>
  );
}
