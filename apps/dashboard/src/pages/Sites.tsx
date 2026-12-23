import { useQuery } from '@tanstack/react-query';
import { AgentPcLine, AgentVersionTag } from '../components/AgentVersion';
import { useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { SITE_STATUSES } from '@netwatch/shared';
import type { OverviewSite, SiteStatus } from '@netwatch/shared';
import { api, errorMessage } from '../lib/api';
import { formatLocalTime, timeAgo } from '../lib/format';
import { PageHeader } from '../components/Layout';
import { SiteLogo } from '../components/SiteLogo';
import {
  Alert,
  Button,
  Card,
  Input,
  LoadingBar,
  Select,
  SiteStatusBadge,
  Td,
  Th,
  cx,
  staggerStyle,
  linkButtonCls,
} from '../components/ui';
import { CreateSiteModal } from './Overview';
import { t } from '../lib/i18n';

const STATUS_LABEL: Record<SiteStatus, string> = {
  online: 'Online',
  offline: 'Offline',
  unknown: 'Awaiting agent',
};

/** All sites of the company as a searchable table. Filters live in the URL (?q=&status=). */
export function SitesPage() {
  const overview = useQuery({
    queryKey: ['overview'],
    queryFn: api.overview,
    refetchInterval: 15_000,
  });
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const status = (params.get('status') ?? '') as SiteStatus | '';
  const [creating, setCreating] = useState(false);
  const navigate = useNavigate();

  const setParam = (key: string, value: string) =>
    setParams(
      (p) => {
        if (value) p.set(key, value);
        else p.delete(key);
        return p;
      },
      { replace: true },
    );

  const all = useMemo(() => overview.data?.sites ?? [], [overview.data]);
  const sites = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return all.filter(
      (s) =>
        (!status || s.site_status === status) && (!needle || s.name.toLowerCase().includes(needle)),
    );
  }, [all, q, status]);

  return (
    <>
      <PageHeader
        title={t('Sites')}
        eyebrow={all.length === 1 ? t('1 site') : t('{n} sites', { n: all.length })}
      >
        <Link to="/pair" className={linkButtonCls}>
          {t('Connect a board')}
        </Link>
        <Button onClick={() => setCreating(true)}>{t('+ New site')}</Button>
      </PageHeader>

      {overview.isError && <Alert>{errorMessage(overview.error)}</Alert>}
      {overview.isPending && <LoadingBar />}

      {overview.isSuccess && (
        <>
          <div className="mb-4 flex flex-wrap gap-2">
            <div className="w-full sm:w-72">
              <Input
                value={q}
                placeholder={t('Search sites')}
                aria-label={t('Search sites')}
                onChange={(e) => setParam('q', e.target.value)}
              />
            </div>
            <div className="w-44">
              <Select
                value={status}
                aria-label={t('Status')}
                onChange={(e) => setParam('status', e.target.value)}
              >
                <option value="">{t('All statuses')}</option>
                {SITE_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {t(STATUS_LABEL[s])}
                  </option>
                ))}
              </Select>
            </div>
          </div>

          <div className="space-y-2 md:hidden">
            {sites.length === 0 && (
              <Card className="px-4 py-8 text-center text-sm text-neutral-500">
                {all.length === 0 ? t('No sites yet.') : t('No sites match these filters.')}
              </Card>
            )}
            {sites.map((s, i) => (
              <SiteCard key={s.id} site={s} i={i} onOpen={() => navigate(`/sites/${s.id}`)} />
            ))}
          </div>
          <Card className="hidden overflow-x-auto md:block">
            <table className="w-full">
              <thead className="border-b border-black/10">
                <tr>
                  <Th>{t('Site')}</Th>
                  <Th>{t('Status')}</Th>
                  <Th className="text-right">{t('Up')}</Th>
                  <Th className="text-right">{t('Down')}</Th>
                  <Th className="text-right">{t('Unknown')}</Th>
                  <Th>{t('Last heartbeat')}</Th>
                  <Th>{t('Agent')}</Th>
                  <Th>{t('Location')}</Th>
                  <Th />
                </tr>
              </thead>
              <tbody className="divide-y divide-black/5">
                {sites.length === 0 && (
                  <tr>
                    <Td colSpan={9} className="py-10 text-center text-neutral-500">
                      {all.length === 0 ? (
                        <>
                          {t('No sites yet.')}{' '}
                          <button
                            type="button"
                            className="font-medium text-black underline"
                            onClick={() => setCreating(true)}
                          >
                            {t('Create the first site')}
                          </button>
                        </>
                      ) : (
                        t('No sites match these filters.')
                      )}
                    </Td>
                  </tr>
                )}
                {sites.map((s, i) => (
                  <SiteRow key={s.id} site={s} i={i} onOpen={() => navigate(`/sites/${s.id}`)} />
                ))}
              </tbody>
            </table>
          </Card>
        </>
      )}

      <CreateSiteModal open={creating} onClose={() => setCreating(false)} />
    </>
  );
}

/** Phone layout of a site row. */
function SiteCard({ site: s, i, onOpen }: { site: OverviewSite; i: number; onOpen: () => void }) {
  return (
    <div className="stagger cursor-pointer" style={staggerStyle(i)} onClick={onOpen}>
      <Card className="p-4 transition-colors active:bg-black/[0.03]">
        <div className="flex items-center gap-3">
          <SiteLogo siteId={s.id} version={s.logo_updated_at} name={s.name} size={40} />
          <div className="min-w-0 flex-1">
            <Link
              to={`/sites/${s.id}`}
              className="block truncate font-medium text-black"
              onClick={(e) => e.stopPropagation()}
            >
              {s.name}
            </Link>
            <div className="mt-1">
              <SiteStatusBadge status={s.site_status} />
            </div>
          </div>
          <span className="font-mono text-xs text-neutral-400">→</span>
        </div>
        <div className="mt-3 grid grid-cols-3 gap-2 border-t border-black/5 pt-3 text-center font-mono">
          <div>
            <div className="text-lg text-emerald-700">{s.devices_up}</div>
            <div className="text-[10px] tracking-wider text-neutral-500 uppercase">{t('Up')}</div>
          </div>
          <div>
            <div className={cx('text-lg', s.devices_down ? 'text-red-600' : 'text-black')}>
              {s.devices_down}
            </div>
            <div className="text-[10px] tracking-wider text-neutral-500 uppercase">{t('Down')}</div>
          </div>
          <div>
            <div className="text-lg text-neutral-500">{s.devices_unknown}</div>
            <div className="text-[10px] tracking-wider text-neutral-500 uppercase">
              {t('Unknown')}
            </div>
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs text-neutral-500">
          <span className="font-mono">
            {t('Heartbeat')} {timeAgo(s.last_heartbeat_at)}
          </span>
          <AgentVersionTag siteId={s.id} compact />
        </div>
      </Card>
    </div>
  );
}

function SiteRow({ site: s, i, onOpen }: { site: OverviewSite; i: number; onOpen: () => void }) {
  const hasPin = s.latitude !== null && s.longitude !== null;
  return (
    <tr
      className="stagger cursor-pointer transition-colors hover:bg-black/[0.03]"
      style={staggerStyle(i)}
      onClick={onOpen}
    >
      <Td>
        <Link
          to={`/sites/${s.id}`}
          className="flex items-center gap-3 font-medium text-black"
          onClick={(e) => e.stopPropagation()}
        >
          <SiteLogo siteId={s.id} version={s.logo_updated_at} name={s.name} size={32} />
          {s.name}
        </Link>
      </Td>
      <Td>
        <SiteStatusBadge status={s.site_status} />
      </Td>
      <Td className="text-right font-mono text-emerald-700">{s.devices_up}</Td>
      <Td className={cx('text-right font-mono', s.devices_down ? 'text-red-600' : 'text-black')}>
        {s.devices_down}
      </Td>
      <Td className="text-right font-mono text-neutral-500">{s.devices_unknown}</Td>
      <Td>
        <span
          className="font-mono text-xs"
          title={s.last_heartbeat_at ? formatLocalTime(s.last_heartbeat_at) : undefined}
        >
          {timeAgo(s.last_heartbeat_at)}
        </span>
      </Td>
      <Td>
        <AgentVersionTag siteId={s.id} compact />
        <AgentPcLine siteId={s.id} />
      </Td>
      <Td>
        {hasPin ? (
          <a
            href={`https://www.openstreetmap.org/?mlat=${s.latitude}&mlon=${s.longitude}#map=17/${s.latitude}/${s.longitude}`}
            target="_blank"
            rel="noreferrer"
            className="font-mono text-xs text-black underline decoration-black/30 hover:decoration-black"
            onClick={(e) => e.stopPropagation()}
          >
            {s.latitude?.toFixed(4)}, {s.longitude?.toFixed(4)}
          </a>
        ) : (
          <span className="text-xs text-neutral-400">—</span>
        )}
      </Td>
      <Td className="text-right font-mono text-xs text-neutral-500">{t('OPEN →')}</Td>
    </tr>
  );
}
