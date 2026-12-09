import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import { EVENT_TYPES, localDayEnd, localDayStart } from '@netwatch/shared';
import type { EventRow, EventType } from '@netwatch/shared';
import { api, errorMessage, exportUrl } from '../lib/api';
import type { EventsQuery } from '../lib/api';
import { formatDuration, formatLocalTime } from '../lib/format';
import {
  Alert,
  Button,
  Card,
  EventBadge,
  Input,
  Label,
  LoadingBar,
  Select,
  Td,
  Th,
  linkButtonCls,
} from './ui';

export const PAGE_SIZE = 50;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Filters live in the URL so they survive reloads and can be shared (and exported in Phase 4). */
export function useEventFilters(fixedSiteId?: string) {
  const [params, setParams] = useSearchParams();
  const get = (k: string) => params.get(k) ?? '';
  const event = get('event');
  const from = get('from');
  const to = get('to');
  const filters = {
    site_id: fixedSiteId ?? get('site_id'),
    device_id: get('device_id'),
    event: (EVENT_TYPES as readonly string[]).includes(event) ? (event as EventType) : undefined,
    from: DAY_RE.test(from) ? from : '',
    to: DAY_RE.test(to) ? to : '',
    page: Math.max(1, Number(get('page')) || 1),
  };
  const query: EventsQuery = {
    site_id: filters.site_id || undefined,
    device_id: filters.device_id || undefined,
    event: filters.event,
    from: filters.from ? localDayStart(filters.from) : undefined,
    to: filters.to ? localDayEnd(filters.to) : undefined,
    page: filters.page,
    page_size: PAGE_SIZE,
  };
  const update = (
    patch: Partial<Record<'site_id' | 'device_id' | 'event' | 'from' | 'to' | 'page', string>>,
  ) => {
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        for (const [k, v] of Object.entries(patch)) {
          if (v) next.set(k, v);
          else next.delete(k);
        }
        if (!('page' in patch)) next.delete('page');
        return next;
      },
      { replace: true },
    );
  };
  return { filters, query, update };
}

export function EventsView({ fixedSiteId }: { fixedSiteId?: string }) {
  const { filters, query, update } = useEventFilters(fixedSiteId);
  const exportFilters = {
    site_id: query.site_id,
    device_id: query.device_id,
    event: query.event,
    from: query.from,
    to: query.to,
  };
  const sites = useQuery({ queryKey: ['sites'], queryFn: api.sites, enabled: !fixedSiteId });
  const devices = useQuery({
    queryKey: ['devices', filters.site_id],
    queryFn: () => api.devices(filters.site_id),
    enabled: Boolean(filters.site_id),
  });
  const events = useQuery({
    queryKey: ['events', query],
    queryFn: () => api.events(query),
    placeholderData: keepPreviousData,
    refetchInterval: 30_000,
  });

  const total = events.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const first = total === 0 ? 0 : (filters.page - 1) * PAGE_SIZE + 1;
  const last = Math.min(total, filters.page * PAGE_SIZE);
  const hasFilters = Boolean(
    (!fixedSiteId && filters.site_id) ||
    filters.device_id ||
    filters.event ||
    filters.from ||
    filters.to,
  );

  return (
    <div className="space-y-4">
      <Card className="flex flex-wrap items-end gap-3 p-3">
        {!fixedSiteId && (
          <Filter label="Site">
            <Select
              value={filters.site_id}
              onChange={(e) => update({ site_id: e.target.value, device_id: '' })}
            >
              <option value="">All sites</option>
              {sites.data?.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
          </Filter>
        )}
        <Filter label="Device">
          <Select
            value={filters.device_id}
            onChange={(e) => update({ device_id: e.target.value })}
            disabled={!filters.site_id}
            title={filters.site_id ? undefined : 'Pick a site first'}
          >
            <option value="">All devices</option>
            {devices.data?.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name} ({d.ip})
              </option>
            ))}
          </Select>
        </Filter>
        <Filter label="Event">
          <Select value={filters.event ?? ''} onChange={(e) => update({ event: e.target.value })}>
            <option value="">All events</option>
            {EVENT_TYPES.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </Select>
        </Filter>
        <Filter label="From">
          <Input
            type="date"
            value={filters.from}
            max={filters.to || undefined}
            onChange={(e) => update({ from: e.target.value })}
          />
        </Filter>
        <Filter label="To">
          <Input
            type="date"
            value={filters.to}
            min={filters.from || undefined}
            onChange={(e) => update({ to: e.target.value })}
          />
        </Filter>
        {hasFilters && (
          <Button
            variant="ghost"
            onClick={() => update({ site_id: '', device_id: '', event: '', from: '', to: '' })}
          >
            Clear
          </Button>
        )}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <DownloadLink
            href={exportUrl(exportFilters, 'xlsx')}
            title="Events and Summary (uptime %) sheets"
          >
            Download Excel
          </DownloadLink>
          <DownloadLink
            href={exportUrl(exportFilters, 'csv')}
            title="Events with the current filters"
          >
            CSV
          </DownloadLink>
          <DownloadLink
            href={exportUrl(exportFilters, 'csv', 'summary')}
            title="Per-device down count, downtime and uptime %"
          >
            Summary CSV
          </DownloadLink>
        </div>
      </Card>

      {events.isError && <Alert>{errorMessage(events.error)}</Alert>}

      <Card className="divide-y divide-black/5 md:hidden">
        {events.data?.items.map((e) => (
          <div key={e.id} className="flex items-start justify-between gap-3 px-3 py-2.5">
            <div className="min-w-0">
              <div className="truncate text-sm text-black">
                {e.device_id === null ? 'Site' : (e.device_name ?? 'deleted device')}
                {e.device_ip && (
                  <span className="ml-2 font-mono text-xs text-neutral-500">{e.device_ip}</span>
                )}
              </div>
              <div className="mt-0.5 font-mono text-[11px] text-neutral-500 tabular-nums">
                {formatLocalTime(e.occurred_at)}
                {!fixedSiteId && e.site_name && ` · ${e.site_name}`}
              </div>
            </div>
            <div className="shrink-0 text-right">
              <EventBadge event={e.event} />
              {e.downtime_sec != null && (
                <div className="mt-1 text-xs text-neutral-500 tabular-nums">
                  {formatDuration(e.downtime_sec)}
                </div>
              )}
            </div>
          </div>
        ))}
        {events.isSuccess && total === 0 && (
          <div className="px-3 py-8 text-center text-sm text-neutral-500">
            No events{hasFilters ? ' match these filters' : ' yet'}.
          </div>
        )}
        {events.isPending && <LoadingBar />}
      </Card>
      <Card className="hidden overflow-x-auto md:block">
        <table className="min-w-full divide-y divide-black/10">
          <thead className="bg-black/[0.02]">
            <tr>
              <Th>Time (Phnom Penh)</Th>
              {!fixedSiteId && <Th>Site</Th>}
              <Th>Device</Th>
              <Th>IP</Th>
              <Th>Event</Th>
              <Th className="text-right">Downtime</Th>
            </tr>
          </thead>
          <tbody className="divide-y divide-black/5">
            {events.data?.items.map((e) => (
              <EventRowView key={e.id} e={e} showSite={!fixedSiteId} />
            ))}
            {events.isSuccess && total === 0 && (
              <tr>
                <Td colSpan={fixedSiteId ? 5 : 6} className="py-8 text-center text-neutral-500">
                  No events{hasFilters ? ' match these filters' : ' yet'}.
                </Td>
              </tr>
            )}
            {events.isPending && (
              <tr>
                <Td colSpan={6} className="px-5">
                  <LoadingBar />
                </Td>
              </tr>
            )}
          </tbody>
        </table>
      </Card>

      <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-neutral-600">
        <span>
          {first}–{last} of {total}
        </span>
        <div className="flex items-center gap-2">
          <Button
            variant="secondary"
            disabled={filters.page <= 1}
            onClick={() => update({ page: String(filters.page - 1) })}
          >
            Previous
          </Button>
          <span>
            Page {Math.min(filters.page, pages)} of {pages}
          </span>
          <Button
            variant="secondary"
            disabled={filters.page >= pages}
            onClick={() => update({ page: String(filters.page + 1) })}
          >
            Next
          </Button>
        </div>
      </div>
    </div>
  );
}

function DownloadLink({
  href,
  title,
  children,
}: {
  href: string;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <a href={href} title={title} download className={linkButtonCls}>
      {children}
    </a>
  );
}

function Filter({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block min-w-36 space-y-1.5">
      <Label className="block">{label}</Label>
      {children}
    </label>
  );
}

function EventRowView({ e, showSite }: { e: EventRow; showSite: boolean }) {
  const siteLevel = e.device_id === null;
  return (
    <tr className="transition-colors hover:bg-black/[0.03]">
      <Td className="font-mono text-xs whitespace-nowrap text-neutral-600 tabular-nums">
        {formatLocalTime(e.occurred_at)}
      </Td>
      {showSite && <Td>{e.site_name ?? <span className="text-neutral-400">deleted site</span>}</Td>}
      <Td>
        {siteLevel ? (
          <span className="text-neutral-400">— site —</span>
        ) : (
          (e.device_name ?? <span className="text-neutral-400">deleted device</span>)
        )}
      </Td>
      <Td className="font-mono">{e.device_ip ?? ''}</Td>
      <Td>
        <EventBadge event={e.event} />
      </Td>
      <Td className="text-right tabular-nums">
        {e.downtime_sec != null ? formatDuration(e.downtime_sec) : ''}
      </Td>
    </tr>
  );
}
