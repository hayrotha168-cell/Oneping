import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import type { Device } from '@netwatch/shared';
import { api, errorMessage } from '../../lib/api';
import { formatDuration, formatLocalTime, timeAgo } from '../../lib/format';
import {
  Alert,
  Button,
  EventBadge,
  Label,
  LoadingBar,
  Modal,
  StatusDot,
  cx,
} from '../../components/ui';
import { t } from '../../lib/i18n';

const PAGE_SIZE = 25;
const WEEK_MS = 7 * 86_400_000;

/** A device's details and its event log (newest first), opened from the Devices table. */
export function DeviceLog({
  siteId,
  device: d,
  onClose,
}: {
  siteId: string;
  device: Device;
  onClose: () => void;
}) {
  const log = useInfiniteQuery({
    queryKey: ['device-log', d.id],
    queryFn: ({ pageParam }) =>
      api.events({ site_id: siteId, device_id: d.id, page: pageParam, page_size: PAGE_SIZE }),
    initialPageParam: 1,
    getNextPageParam: (last) =>
      last.page * last.page_size < last.total ? last.page + 1 : undefined,
    refetchInterval: 15_000,
  });

  // Last 7 days: outages and total downtime (UP events carry how long the device was down).
  const week = useQuery({
    queryKey: ['device-week', d.id],
    queryFn: () =>
      api.events({ site_id: siteId, device_id: d.id, from: Date.now() - WEEK_MS, page_size: 500 }),
    refetchInterval: 60_000,
  });
  const weekItems = week.data?.items ?? [];
  const outages = weekItems.filter((e) => e.event === 'DOWN').length;
  const downSec = weekItems.reduce((sum, e) => sum + (e.downtime_sec ?? 0), 0);
  const uptime = week.isSuccess ? Math.max(0, 100 - (downSec * 1000 * 100) / WEEK_MS) : null;

  const items = log.data?.pages.flatMap((p) => p.items) ?? [];
  const total = log.data?.pages[0]?.total ?? 0;

  return (
    <Modal
      open
      wide
      title={t('Device log · {name}', { name: d.name })}
      onClose={onClose}
      footer={
        <>
          <Link
            to={`/sites/${siteId}?tab=events&device_id=${d.id}`}
            className="mr-auto self-center font-mono text-xs tracking-wide text-black uppercase underline decoration-black/30 hover:decoration-black"
          >
            {t('All events · filters & export →')}
          </Link>
          <Button variant="secondary" onClick={onClose}>
            {t('Close')}
          </Button>
        </>
      }
    >
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
        <span className="flex items-center gap-2">
          <StatusDot status={d.enabled ? d.status : 'unknown'} />
          <span className="font-medium text-black capitalize">
            {d.enabled ? t(d.status) : t('disabled')}
          </span>
        </span>
        <span className="font-mono text-xs text-neutral-800">{d.ip}</span>
        <span className="text-neutral-600">{d.type}</span>
        <span className="font-mono text-xs text-neutral-600">
          {d.latency_ms != null ? `${d.latency_ms} ms` : '—'}
        </span>
        <span
          className="text-neutral-600"
          title={d.last_seen_at ? formatLocalTime(d.last_seen_at) : undefined}
        >
          {t('seen')} {timeAgo(d.last_seen_at)}
        </span>
      </div>

      <div className="grid grid-cols-3 gap-2">
        <WeekStat
          label={t('Uptime · 7 d')}
          value={uptime == null ? '…' : `${uptime.toFixed(2)}%`}
        />
        <WeekStat
          label={t('Outages · 7 d')}
          value={week.isSuccess ? String(outages) : '…'}
          tone={outages ? 'text-red-600' : undefined}
        />
        <WeekStat
          label={t('Downtime · 7 d')}
          value={week.isSuccess ? (downSec ? formatDuration(downSec) : '0') : '…'}
        />
      </div>

      {log.isError && <Alert>{errorMessage(log.error)}</Alert>}
      {log.isPending && <LoadingBar />}
      {log.isSuccess && (
        <div className="max-h-[45vh] overflow-y-auto rounded-lg border border-black/10 bg-white">
          {items.length === 0 ? (
            <p className="px-4 py-8 text-center text-sm text-neutral-500">
              {t('No events yet. Events appear when the device goes down or comes back up.')}
            </p>
          ) : (
            <ol className="divide-y divide-black/5">
              {items.map((e) => (
                <li key={e.id} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                  <EventBadge event={e.event} />
                  <span className="flex-1 text-neutral-700">
                    {e.event === 'UP' && e.downtime_sec != null
                      ? t('Back up after {d}', { d: formatDuration(e.downtime_sec) })
                      : e.event === 'DOWN'
                        ? t('Stopped answering pings')
                        : ''}
                    {e.latency_ms != null && (
                      <span className="ml-2 font-mono text-xs text-neutral-500">
                        {e.latency_ms} ms
                      </span>
                    )}
                  </span>
                  <span
                    className="font-mono text-xs whitespace-nowrap text-neutral-600"
                    title={timeAgo(e.occurred_at)}
                  >
                    {formatLocalTime(e.occurred_at)}
                  </span>
                </li>
              ))}
            </ol>
          )}
          {log.hasNextPage && (
            <div className="border-t border-black/5 p-2 text-center">
              <Button
                variant="ghost"
                disabled={log.isFetchingNextPage}
                onClick={() => void log.fetchNextPage()}
              >
                {log.isFetchingNextPage
                  ? t('Loading…')
                  : t('Load more ({n} of {total})', { n: items.length, total })}
              </Button>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}

function WeekStat({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div className="rounded-lg border border-black/10 bg-white px-3 py-2">
      <Label>{label}</Label>
      <div className={cx('mt-0.5 font-mono text-lg font-semibold text-black tabular-nums', tone)}>
        {value}
      </div>
    </div>
  );
}
