import { useQuery } from '@tanstack/react-query';
import { Link, useParams, useSearchParams } from 'react-router';
import { api, errorMessage } from '../../lib/api';
import { formatLocalTime, timeAgo } from '../../lib/format';
import { PageHeader } from '../../components/Layout';
import { Alert, SiteStatusBadge, cx } from '../../components/ui';
import { EventsView } from '../../components/EventsView';
import { DevicesTab } from './DevicesTab';
import { InstallTab } from './InstallTab';
import { SettingsTab } from './SettingsTab';

const TABS = [
  ['devices', 'Devices'],
  ['settings', 'Settings'],
  ['install', 'Install'],
  ['events', 'Events'],
] as const;
type Tab = (typeof TABS)[number][0];

export function SitePage() {
  const { id = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const tab = (TABS.find(([t]) => t === params.get('tab'))?.[0] ?? 'devices') as Tab;
  const site = useQuery({
    queryKey: ['site', id],
    queryFn: () => api.site(id),
    refetchInterval: 15_000,
  });

  if (site.isPending) return <p className="text-sm text-slate-500">Loading…</p>;
  if (site.isError) {
    return (
      <div className="space-y-3">
        <Alert>{errorMessage(site.error)}</Alert>
        <Link to="/" className="text-sm text-blue-600 hover:underline">
          ← Back to overview
        </Link>
      </div>
    );
  }
  const s = site.data;

  return (
    <>
      <Link to="/" className="text-sm text-slate-500 hover:text-slate-700">
        ← Overview
      </Link>
      <PageHeader
        title={
          <span className="flex items-center gap-3">
            {s.name} <SiteStatusBadge status={s.site_status} />
          </span>
        }
      >
        <span
          className="text-sm text-slate-500"
          title={s.last_heartbeat_at ? formatLocalTime(s.last_heartbeat_at) : undefined}
        >
          Last heartbeat {timeAgo(s.last_heartbeat_at)} · config v{s.config_version}
        </span>
      </PageHeader>

      <div role="tablist" className="mb-5 flex gap-1 border-b border-slate-200">
        {TABS.map(([key, label]) => (
          <button
            key={key}
            role="tab"
            aria-selected={tab === key}
            onClick={() => setParams({ tab: key })}
            className={cx(
              '-mb-px border-b-2 px-3 py-2 text-sm font-medium',
              tab === key
                ? 'border-blue-600 text-blue-700'
                : 'border-transparent text-slate-500 hover:text-slate-800',
            )}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === 'devices' && <DevicesTab site={s} />}
      {tab === 'settings' && <SettingsTab site={s} />}
      {tab === 'install' && <InstallTab site={s} />}
      {tab === 'events' && <EventsView fixedSiteId={s.id} />}
    </>
  );
}
