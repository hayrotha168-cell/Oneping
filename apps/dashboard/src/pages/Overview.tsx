import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import type { OverviewSite, SiteLocation } from '@netwatch/shared';
import { api, errorMessage } from '../lib/api';
import { LocationPicker, SitesMap } from '../components/SiteMap';
import { LogoPicker, SiteLogo } from '../components/SiteLogo';
import { DEFAULT_DEVICES_KEY } from '../components/DeviceSettings';
import { formatLocalTime, timeAgo } from '../lib/format';
import { PageHeader } from '../components/Layout';
import {
  Alert,
  Button,
  Card,
  Field,
  Input,
  Label,
  LoadingBar,
  Modal,
  SiteStatusBadge,
  cx,
  staggerStyle,
  trackGlow,
} from '../components/ui';
import { t } from '../lib/i18n';

export function OverviewPage() {
  const overview = useQuery({
    queryKey: ['overview'],
    queryFn: api.overview,
    refetchInterval: 15_000,
  });
  const [creating, setCreating] = useState(false);
  const sites = overview.data?.sites ?? [];
  const totals = sites.reduce(
    (acc, s) => ({
      online: acc.online + (s.site_status === 'online' ? 1 : 0),
      offline: acc.offline + (s.site_status === 'offline' ? 1 : 0),
      down: acc.down + s.devices_down,
    }),
    { online: 0, offline: 0, down: 0 },
  );

  return (
    <>
      <PageHeader title={t('Network overview')} eyebrow={t('Live · refreshes every 15 s')}>
        <Button onClick={() => setCreating(true)}>{t('+ New site')}</Button>
      </PageHeader>

      {overview.isError && <Alert>{errorMessage(overview.error)}</Alert>}
      {overview.isPending && <LoadingBar label={t('Connecting')} />}

      {sites.length > 0 && (
        <div className="mb-8 grid grid-cols-2 overflow-hidden rounded-xl border border-black/10 bg-black/10 sm:grid-cols-4 [&>*]:bg-neutral-50">
          <Metric label={t('Sites')} value={sites.length} i={0} />
          <Metric label={t('Online')} value={totals.online} i={1} tone="up" />
          <Metric
            label={t('Offline')}
            value={totals.offline}
            i={2}
            tone={totals.offline ? 'down' : undefined}
          />
          <Metric
            label={t('Devices down')}
            value={totals.down}
            i={3}
            tone={totals.down ? 'down' : undefined}
          />
        </div>
      )}

      {overview.isSuccess && sites.length === 0 && (
        <Card glow className="p-10 text-center">
          <Label>{t('No sites')}</Label>
          <p className="mt-2 text-lg text-black">{t('Nothing is being monitored yet.')}</p>
          <p className="mt-1 text-sm text-neutral-500">
            {t(
              "Create a site, add its devices, then install the agent with the site's install key.",
            )}
          </p>
          <Button className="mt-5" onClick={() => setCreating(true)}>
            {t('Create the first site')}
          </Button>
        </Card>
      )}

      {sites.length > 0 && (
        <div className="stagger mb-8" style={staggerStyle(4)}>
          <MapCard sites={sites} />
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {sites.map((s, i) => (
          <SiteCard key={s.id} site={s} i={i} />
        ))}
      </div>

      <CreateSiteModal open={creating} onClose={() => setCreating(false)} />
    </>
  );
}

/** Animates from the previous value to the new one. */
function useCountUp(target: number, ms = 700): number {
  const [value, setValue] = useState(0);
  const from = useRef(0);
  useEffect(() => {
    const start = performance.now();
    const origin = from.current;
    let raf = 0;
    const step = (time: number) => {
      const p = Math.min(1, (time - start) / ms);
      const eased = 1 - (1 - p) ** 3;
      setValue(Math.round(origin + (target - origin) * eased));
      if (p < 1) raf = requestAnimationFrame(step);
      else from.current = target;
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target, ms]);
  return value;
}

function Metric({
  label,
  value,
  i,
  tone,
}: {
  label: string;
  value: number;
  i: number;
  tone?: 'up' | 'down';
}) {
  const shown = useCountUp(value);
  return (
    <div className="stagger px-5 py-4" style={staggerStyle(i)}>
      <Label>{label}</Label>
      <div
        className={cx(
          'mt-1 font-mono text-3xl font-semibold tabular-nums',
          tone === 'up' && 'text-emerald-600',
          tone === 'down' && 'text-red-600',
          !tone && 'text-black',
        )}
      >
        {String(shown).padStart(2, '0')}
      </div>
    </div>
  );
}

function SiteCard({ site, i }: { site: OverviewSite; i: number }) {
  const total = site.devices_up + site.devices_down + site.devices_unknown;
  const pct = (n: number) => (total ? (n / total) * 100 : 0);
  const offline = site.site_status === 'offline';
  return (
    <Link
      to={`/sites/${site.id}`}
      onMouseMove={trackGlow}
      style={staggerStyle(i)}
      className={cx(
        'glow stagger group block rounded-xl border bg-neutral-50/80 p-5 backdrop-blur-sm transition-all duration-300 hover:-translate-y-0.5 hover:border-black/40 focus:ring-2 focus:ring-black/40 focus:outline-none',
        offline ? 'border-red-500/40' : 'border-black/10',
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-3">
          <SiteLogo siteId={site.id} version={site.logo_updated_at} name={site.name} />
          <h2 className="truncate font-semibold text-black">{site.name}</h2>
        </div>
        <SiteStatusBadge status={site.site_status} />
      </div>

      <dl className="mt-5 grid grid-cols-3 gap-px overflow-hidden rounded-lg border border-black/10 bg-black/10 text-center [&>*]:bg-white">
        <Stat label={t('Up')} value={site.devices_up} tone="text-emerald-600" />
        <Stat
          label={t('Down')}
          value={site.devices_down}
          tone={site.devices_down ? 'text-red-600' : 'text-black'}
        />
        <Stat label={t('Unknown')} value={site.devices_unknown} tone="text-neutral-500" />
      </dl>

      {/* device health bar */}
      <div className="mt-4 flex h-1 overflow-hidden rounded-full bg-black/10">
        <div
          className="bg-emerald-500 transition-all duration-700"
          style={{ width: `${pct(site.devices_up)}%` }}
        />
        <div
          className="bg-red-500 transition-all duration-700"
          style={{ width: `${pct(site.devices_down)}%` }}
        />
      </div>

      <div className="mt-4 flex items-center justify-between font-mono text-[11px] text-neutral-500">
        <span title={site.last_heartbeat_at ? formatLocalTime(site.last_heartbeat_at) : undefined}>
          {t('HB')} {timeAgo(site.last_heartbeat_at)}
        </span>
        <span className="text-neutral-400 transition-all duration-300 group-hover:translate-x-1 group-hover:text-black">
          {t('OPEN →')}
        </span>
      </div>
    </Link>
  );
}

function Stat({ label, value, tone }: { label: string; value: number; tone: string }) {
  return (
    <div className="py-2.5">
      <dd className={`font-mono text-xl font-semibold tabular-nums ${tone}`}>{value}</dd>
      <dt className="font-mono text-[10px] tracking-widest text-neutral-400 uppercase">{label}</dt>
    </div>
  );
}

const NO_LOCATION: SiteLocation = { latitude: null, longitude: null };

export function CreateSiteModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [name, setName] = useState('');
  const [location, setLocation] = useState<SiteLocation>(NO_LOCATION);
  const [logo, setLogo] = useState<{ blob: Blob; url: string } | null>(null);
  const [withDefaults, setWithDefaults] = useState(true);
  const defaults = useQuery({
    queryKey: DEFAULT_DEVICES_KEY,
    queryFn: api.defaultDevices,
    enabled: open,
  });
  const qc = useQueryClient();
  const navigate = useNavigate();
  const create = useMutation({
    mutationFn: async () => {
      const site = await api.createSite({
        name,
        ...location,
        add_default_devices: withDefaults,
      });
      // The site exists even if the logo upload fails; it can be added in Settings.
      if (logo) await api.uploadLogo(site.id, logo.blob).catch(() => undefined);
      return site;
    },
    onSuccess: (site) => {
      void qc.invalidateQueries({ queryKey: ['overview'] });
      setName('');
      setLocation(NO_LOCATION);
      setLogo(null);
      onClose();
      navigate(`/sites/${site.id}?tab=devices`);
    },
  });
  return (
    <Modal
      open={open}
      title={t('New site')}
      wide
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button type="submit" form="create-site" disabled={create.isPending || !name.trim()}>
            {create.isPending ? t('Creating…') : t('Create site')}
          </Button>
        </>
      }
    >
      <form
        id="create-site"
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate();
        }}
      >
        <Field
          label={t('Site name')}
          hint={t('Ping interval, timeout, threshold and Telegram can be set afterwards.')}
        >
          {(id) => (
            <Input
              id={id}
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoFocus
              maxLength={120}
            />
          )}
        </Field>
        <div className="mt-4 space-y-1.5">
          <Label>{t('Logo')}</Label>
          <LogoPicker
            preview={logo?.url ?? null}
            name={name}
            onPick={(blob) => setLogo({ blob, url: URL.createObjectURL(blob) })}
            onRemove={() => setLogo(null)}
          />
        </div>
        {(defaults.data?.length ?? 0) > 0 && (
          <label className="mt-4 flex items-start gap-2 text-sm text-neutral-700">
            <input
              type="checkbox"
              checked={withDefaults}
              onChange={(e) => setWithDefaults(e.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-black/10"
            />
            <span>
              {t('Add the default devices ({names}).', {
                names: defaults.data?.map((d) => d.name).join(', ') ?? '',
              })}{' '}
              <Link
                to="/company"
                className="text-black underline decoration-black/30"
                onClick={onClose}
              >
                {t('Edit list')}
              </Link>
            </span>
          </label>
        )}
        <div className="mt-4 space-y-1.5">
          <Label>{t('Location')}</Label>
          <LocationPicker value={location} onChange={setLocation} />
        </div>
      </form>
      {create.isError && <Alert>{errorMessage(create.error)}</Alert>}
    </Modal>
  );
}

const MAP_HIDDEN_KEY = 'oneping.overview.mapHidden';

/** The sites map with a Hide / Show button; the choice is remembered in this browser. */
function MapCard({ sites }: { sites: OverviewSite[] }) {
  const [hidden, setHidden] = useState(() => localStorage.getItem(MAP_HIDDEN_KEY) === '1');
  const toggle = () => {
    const next = !hidden;
    setHidden(next);
    if (next) localStorage.setItem(MAP_HIDDEN_KEY, '1');
    else localStorage.removeItem(MAP_HIDDEN_KEY);
  };
  return (
    <div>
      <div className="mb-2 flex items-center justify-between">
        <Label>{t('Map')}</Label>
        <Button variant="secondary" onClick={toggle} aria-expanded={!hidden}>
          {hidden ? t('Show map') : t('Hide map')}
        </Button>
      </div>
      {!hidden && <SitesMap sites={sites} />}
    </div>
  );
}
