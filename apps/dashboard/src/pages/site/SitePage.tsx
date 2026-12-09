import { useQuery } from '@tanstack/react-query';
import { Link, useParams, useSearchParams } from 'react-router';
import { api, errorMessage } from '../../lib/api';
import { formatLocalTime, timeAgo } from '../../lib/format';
import { PageHeader } from '../../components/Layout';
import { SiteLogo } from '../../components/SiteLogo';
import { AgentPcInfo, AgentVersionTag } from '../../components/AgentVersion';
import { Alert, LoadingBar, SiteStatusBadge, cx } from '../../components/ui';
import { EventsView } from '../../components/EventsView';
import { DevicesTab } from './DevicesTab';
import { InstallTab } from './InstallTab';
import { SettingsTab } from './SettingsTab';
import { t } from '../../lib/i18n';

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
  const tab = (TABS.find(([k]) => k === params.get('tab'))?.[0] ?? 'devices') as Tab;
  const site = useQuery({
    queryKey: ['site', id],
    queryFn: () => api.site(id),
    refetchInterval: 15_000,
  });

  if (site.isPending) return <LoadingBar label={t('Loading site')} />;
  if (site.isError) {
    return (
      <div className="space-y-3">
        <Alert>{errorMessage(site.error)}</Alert>
        <Link to="/" className="font-mono text-xs text-neutral-600 hover:text-black">
          {t('← Back to overview')}
        </Link>
      </div>
    );
  }
  const s = site.data;

  return (
    <>
      <Link
        to="/sites"
        className="mb-3 inline-block font-mono text-[11px] tracking-[0.14em] text-neutral-500 uppercase transition-colors hover:text-black"
      >
        ← {t('Sites')}
      </Link>
      <PageHeader
        eyebrow={t('Site')}
        title={
          <span className="flex items-center gap-3">
            <SiteLogo siteId={s.id} version={s.logo_updated_at} name={s.name} size={44} />
            {s.name} <SiteStatusBadge status={s.site_status} />
          </span>
        }
      >
        <AgentVersionTag siteId={s.id} />
        <span
          className="font-mono text-xs text-neutral-500"
          title={s.last_heartbeat_at ? formatLocalTime(s.last_heartbeat_at) : undefined}
        >
          {t('Last heartbeat')} {timeAgo(s.last_heartbeat_at)} · config v{s.config_version}
        </span>
      </PageHeader>
      <AgentPcInfo siteId={s.id} />

      <div
        role="tablist"
        className="mb-6 flex gap-1 overflow-x-auto border-b border-black/10 whitespace-nowrap"
      >
        {TABS.map(([key, label]) => (
          <button
            key={key}
            role="tab"
            aria-selected={tab === key}
            onClick={() => setParams({ tab: key })}
            className={cx(
              '-mb-px border-b px-4 py-2.5 font-mono text-xs tracking-[0.14em] uppercase transition-all duration-200',
              tab === key
                ? 'border-black text-black'
                : 'border-transparent text-neutral-500 hover:border-black/30 hover:text-neutral-800',
            )}
          >
            {t(label)}
          </button>
        ))}
      </div>

      <div key={tab} className="animate-rise">
        {tab === 'devices' && <DevicesTab site={s} />}
        {tab === 'settings' && <SettingsTab site={s} />}
        {tab === 'install' && <InstallTab site={s} />}
        {tab === 'events' && <EventsView fixedSiteId={s.id} />}
      </div>
    </>
  );
}
