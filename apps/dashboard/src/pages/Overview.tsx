import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import type { OverviewSite } from '@netwatch/shared';
import { api, errorMessage } from '../lib/api';
import { formatLocalTime, timeAgo } from '../lib/format';
import { PageHeader } from '../components/Layout';
import { Alert, Button, Card, Field, Input, Modal, SiteStatusBadge } from '../components/ui';

export function OverviewPage() {
  const overview = useQuery({
    queryKey: ['overview'],
    queryFn: api.overview,
    refetchInterval: 15_000,
  });
  const [creating, setCreating] = useState(false);
  const sites = overview.data?.sites ?? [];
  const totals = sites.reduce(
    (t, s) => ({
      online: t.online + (s.site_status === 'online' ? 1 : 0),
      offline: t.offline + (s.site_status === 'offline' ? 1 : 0),
      down: t.down + s.devices_down,
    }),
    { online: 0, offline: 0, down: 0 },
  );

  return (
    <>
      <PageHeader title="Overview">
        <Button onClick={() => setCreating(true)}>New site</Button>
      </PageHeader>

      {overview.isError && <Alert>{errorMessage(overview.error)}</Alert>}
      {overview.isPending && <p className="text-sm text-slate-500">Loading…</p>}

      {sites.length > 0 && (
        <p className="mb-4 text-sm text-slate-600">
          {sites.length} sites · <span className="text-green-700">{totals.online} online</span> ·{' '}
          <span className={totals.offline ? 'text-red-700' : ''}>{totals.offline} offline</span> ·{' '}
          <span className={totals.down ? 'text-red-700' : ''}>{totals.down} devices down</span>
          <span className="text-slate-400"> · refreshes every 15 s</span>
        </p>
      )}

      {overview.isSuccess && sites.length === 0 && (
        <Card className="p-8 text-center">
          <p className="text-slate-700">No sites yet.</p>
          <p className="mt-1 text-sm text-slate-500">
            Create a site, add its devices, then install the agent with the site's install key.
          </p>
          <Button className="mt-4" onClick={() => setCreating(true)}>
            Create the first site
          </Button>
        </Card>
      )}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {sites.map((s) => (
          <SiteCard key={s.id} site={s} />
        ))}
      </div>

      <CreateSiteModal open={creating} onClose={() => setCreating(false)} />
    </>
  );
}

function SiteCard({ site }: { site: OverviewSite }) {
  return (
    <Link
      to={`/sites/${site.id}`}
      className="block rounded-lg focus:ring-2 focus:ring-blue-500 focus:outline-none"
    >
      <Card
        className={`h-full p-4 transition-shadow hover:shadow-md ${site.site_status === 'offline' ? 'border-red-300' : ''}`}
      >
        <div className="flex items-start justify-between gap-2">
          <h2 className="font-semibold text-slate-900">{site.name}</h2>
          <SiteStatusBadge status={site.site_status} />
        </div>
        <dl className="mt-4 grid grid-cols-3 gap-2 text-center">
          <Stat label="Up" value={site.devices_up} tone="text-green-700" />
          <Stat
            label="Down"
            value={site.devices_down}
            tone={site.devices_down ? 'text-red-700' : 'text-slate-900'}
          />
          <Stat label="Unknown" value={site.devices_unknown} tone="text-slate-500" />
        </dl>
        <p
          className="mt-4 text-xs text-slate-500"
          title={site.last_heartbeat_at ? formatLocalTime(site.last_heartbeat_at) : undefined}
        >
          Last heartbeat: {timeAgo(site.last_heartbeat_at)}
        </p>
      </Card>
    </Link>
  );
}

function Stat({ label, value, tone }: { label: string; value: number; tone: string }) {
  return (
    <div className="rounded-md bg-slate-50 py-2">
      <dd className={`text-xl font-semibold tabular-nums ${tone}`}>{value}</dd>
      <dt className="text-xs text-slate-500">{label}</dt>
    </div>
  );
}

function CreateSiteModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [name, setName] = useState('');
  const qc = useQueryClient();
  const navigate = useNavigate();
  const create = useMutation({
    mutationFn: () => api.createSite({ name }),
    onSuccess: (site) => {
      void qc.invalidateQueries({ queryKey: ['overview'] });
      setName('');
      onClose();
      navigate(`/sites/${site.id}?tab=devices`);
    },
  });
  return (
    <Modal
      open={open}
      title="New site"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="create-site" disabled={create.isPending || !name.trim()}>
            {create.isPending ? 'Creating…' : 'Create site'}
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
          label="Site name"
          hint="Ping interval, timeout, threshold and Telegram can be set afterwards."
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
      </form>
      {create.isError && <Alert>{errorMessage(create.error)}</Alert>}
    </Modal>
  );
}
