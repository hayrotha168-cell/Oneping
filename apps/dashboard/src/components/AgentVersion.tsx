import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import {
  RESTART_MIN_AGENT_VERSION,
  canUpdateAgent,
  compareVersions,
  isEsp32Agent,
  releaseFor,
} from '@netwatch/shared';
import type { Site } from '@netwatch/shared';
import { api, errorMessage } from '../lib/api';
import { Button, ConfirmModal, cx } from './ui';
import { t } from '../lib/i18n';

export const AGENT_VERSIONS_KEY = ['agent-versions'];

/** Every site's agent version and the latest release (one shared, cached query). */
export function useAgentVersions() {
  return useQuery({ queryKey: AGENT_VERSIONS_KEY, queryFn: api.agentVersions, staleTime: 30_000 });
}

/**
 * "Agent v0.1.4" for a site, with "update available" / "updating" when the latest release is
 * newer. Links to the Versions page.
 */
export function AgentVersionTag({
  siteId,
  compact = false,
}: {
  siteId: string;
  compact?: boolean;
}) {
  const q = useAgentVersions();
  const site = q.data?.sites.find((s) => s.id === siteId);
  if (!q.data) return null;
  const latest = releaseFor(q.data, site?.agent_version ?? null)?.version;
  if (!site?.agent_version) {
    return (
      <span className="font-mono text-xs text-neutral-400">
        {compact ? '—' : t('No agent yet')}
      </span>
    );
  }
  const behind = !!latest && canUpdateAgent(site.agent_version, latest);
  const updating = behind && site.update_to === latest;
  return (
    <Link
      to="/versions"
      onClick={(e) => e.stopPropagation()}
      title={site.hostname ? `PC: ${site.hostname}` : undefined}
      className="inline-flex items-center gap-1.5 font-mono text-xs whitespace-nowrap text-neutral-600 hover:text-black"
    >
      {compact ? `v${site.agent_version}` : t('Agent v{version}', { version: site.agent_version })}
      {behind && (
        <span
          className={cx(
            'rounded px-1.5 py-0.5 text-[10px] tracking-wide uppercase',
            updating ? 'bg-black text-white' : 'bg-amber-500/15 text-amber-800',
          )}
        >
          {updating
            ? site.update_force
              ? t('Forced')
              : t('Updating')
            : t('v{version} available', { version: latest ?? '' })}
        </span>
      )}
    </Link>
  );
}

/** Agents before this version do not report the PC's LAN IP. */
const LOCAL_IP_MIN_AGENT_VERSION = '0.1.7';

/** PC name, PC (LAN) IP and public IP of a site's agent, for the site header. */
export function AgentPcInfo({ site: siteData }: { site: Site }) {
  const siteId = siteData.id;
  const q = useAgentVersions();
  const site = q.data?.sites.find((s) => s.id === siteId);
  if (!site?.agent_version) return null;
  const oldAgent = compareVersions(site.agent_version, LOCAL_IP_MIN_AGENT_VERSION) < 0;
  return (
    <div className="mb-6 flex flex-wrap gap-x-10 gap-y-3 rounded-lg border border-black/10 bg-white/70 px-4 py-3">
      <PcFact label={t('PC name')} value={site.hostname} />
      <PcFact
        label={t('PC IP')}
        value={site.local_ip}
        missing={
          oldAgent
            ? t('needs agent v{version}', { version: LOCAL_IP_MIN_AGENT_VERSION })
            : undefined
        }
      />
      <PcFact label={t('Public IP')} value={site.public_ip} />
      <div className="ml-auto flex flex-wrap items-center gap-2 self-center">
        <RestartAgent site={siteData} version={site.agent_version} hostname={site.hostname} />
        <DisconnectAgent siteId={siteId} hostname={site.hostname} />
      </div>
    </div>
  );
}

/** Restarts the site's agent: the OnePing app on a PC (not the PC), or the whole ESP32 board. */
function RestartAgent({
  site,
  version,
  hostname,
}: {
  site: Site;
  version: string;
  hostname: string | null;
}) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const restart = useMutation({
    mutationFn: () => api.restartAgent(site.id),
    onSuccess: (updated) => {
      setOpen(false);
      qc.setQueryData(['site', site.id], updated);
    },
  });
  const tooOld = compareVersions(version, RESTART_MIN_AGENT_VERSION) < 0;
  const waiting = site.agent_restart_at !== null;
  const who = hostname ?? t('this PC');
  return (
    <div>
      <Button
        variant="secondary"
        disabled={tooOld || waiting || site.site_status !== 'online'}
        title={
          tooOld ? t('needs agent v{version}', { version: RESTART_MIN_AGENT_VERSION }) : undefined
        }
        onClick={() => setOpen(true)}
      >
        {waiting ? t('Restarting…') : t('Restart')}
      </Button>
      <ConfirmModal
        open={open}
        title={t('Restart agent')}
        message={
          isEsp32Agent(version)
            ? t(
                'Restart the board {who}? It restarts within about a minute. Monitoring pauses for about 20 seconds.',
                { who },
              )
            : t(
                'Restart OnePing Agent on {who}? Only the app restarts, not the PC, within about a minute. Monitoring pauses for a few seconds.',
                { who },
              )
        }
        confirmLabel={t('Restart')}
        busy={restart.isPending}
        error={restart.isError ? errorMessage(restart.error) : null}
        onConfirm={() => restart.mutate()}
        onClose={() => {
          setOpen(false);
          restart.reset();
        }}
      />
    </div>
  );
}

/** Agents before this version cannot reset themselves: they show "Rejected" until reinstalled. */
const SELF_RESET_MIN_AGENT_VERSION = '0.1.8';

/** Disconnects the site's agent (its PC stops monitoring; connect again with the install key). */
function DisconnectAgent({ siteId, hostname }: { siteId: string; hostname: string | null }) {
  const qc = useQueryClient();
  const q = useAgentVersions();
  const version = q.data?.sites.find((s) => s.id === siteId)?.agent_version ?? null;
  const [open, setOpen] = useState(false);
  const disconnect = useMutation({
    mutationFn: () => api.disconnectAgent(siteId),
    onSuccess: () => {
      setOpen(false);
      for (const key of [AGENT_VERSIONS_KEY, ['site', siteId], ['devices', siteId], ['overview']]) {
        void qc.invalidateQueries({ queryKey: key });
      }
    },
  });
  const selfResets = !!version && compareVersions(version, SELF_RESET_MIN_AGENT_VERSION) >= 0;
  return (
    <div>
      <Button
        variant="secondary"
        className="border-red-600/40 text-red-600 hover:border-red-600 hover:bg-red-50"
        onClick={() => setOpen(true)}
      >
        {t('Disconnect')}
      </Button>
      <ConfirmModal
        open={open}
        title={t('Disconnect agent')}
        message={
          <>
            {t('Disconnect')} <strong>{hostname ?? t('this PC')}</strong>{' '}
            {t(
              'from this site? It stops monitoring right away and the site shows Awaiting agent (no offline alert).',
            )}{' '}
            {selfResets
              ? t('Soon after, the agent clears its data and shows the connect form.')
              : t(
                  'Its agent (v{version}) cannot reset itself: it shows Rejected until OnePing is reinstalled on that PC.',
                  { version: version ?? '?' },
                )}{' '}
            {t('To connect a PC again, use the install key on the Install tab.')}
          </>
        }
        confirmLabel={t('Disconnect')}
        busy={disconnect.isPending}
        error={disconnect.isError ? errorMessage(disconnect.error) : null}
        onConfirm={() => disconnect.mutate()}
        onClose={() => {
          setOpen(false);
          disconnect.reset();
        }}
      />
    </div>
  );
}

function PcFact({
  label,
  value,
  missing,
}: {
  label: string;
  value: string | null;
  missing?: string;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="min-w-0">
      <div className="font-mono text-[11px] font-medium tracking-[0.14em] text-neutral-500 uppercase">
        {label}
      </div>
      {value ? (
        <button
          type="button"
          title={t('Copy')}
          onClick={() =>
            void navigator.clipboard?.writeText(value).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            })
          }
          className="mt-0.5 font-mono text-sm text-black hover:underline"
        >
          {value}
          {copied && <span className="ml-2 text-xs text-neutral-500">{t('copied')}</span>}
        </button>
      ) : (
        <div className="mt-0.5 font-mono text-sm text-neutral-400">{missing ?? '—'}</div>
      )}
    </div>
  );
}

/** "DESKTOP-1 · 192.168.1.20" under the version in the Sites list. */
export function AgentPcLine({ siteId }: { siteId: string }) {
  const q = useAgentVersions();
  const site = q.data?.sites.find((s) => s.id === siteId);
  if (!site?.hostname) return null;
  return (
    <div
      className="mt-0.5 font-mono text-[11px] whitespace-nowrap text-neutral-500"
      title={site.public_ip ? `${t('Public IP')} ${site.public_ip}` : undefined}
    >
      {site.hostname}
      {site.local_ip && ` · ${site.local_ip}`}
    </div>
  );
}
