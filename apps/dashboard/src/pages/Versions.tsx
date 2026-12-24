import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import {
  ESP32_UPDATE_MIN_AGENT_VERSION,
  FORCE_UPDATE_MIN_AGENT_VERSION,
  compareVersions,
  isEsp32Agent,
  releaseFor,
} from '@netwatch/shared';
import type { AgentRelease, AgentVersionSite, AgentVersionsResponse } from '@netwatch/shared';
import { Link } from 'react-router';
import { api, errorMessage } from '../lib/api';
import { useMe } from '../lib/auth';
import { formatLocalTime, timeAgo } from '../lib/format';
import { PageHeader } from '../components/Layout';
import {
  Alert,
  Button,
  Card,
  ConfirmModal,
  Label,
  LoadingBar,
  SiteStatusBadge,
  Td,
  Th,
  cx,
  staggerStyle,
} from '../components/ui';
import { t } from '../lib/i18n';

const VERSIONS_KEY = ['agent-versions'];

type RowState = 'current' | 'forced' | 'approved' | 'outdated' | 'esp32' | 'unknown';

function rowState(site: AgentVersionSite, data: AgentVersionsResponse): RowState {
  const latest = releaseFor(data, site.agent_version)?.version;
  if (
    isEsp32Agent(site.agent_version) &&
    (!latest || compareVersions(site.agent_version ?? '', ESP32_UPDATE_MIN_AGENT_VERSION) < 0)
  )
    return 'esp32';
  if (!latest || !site.agent_version) return 'unknown';
  if (compareVersions(site.agent_version, latest) >= 0) return 'current';
  if (site.update_to !== latest) return 'outdated';
  return site.update_force ? 'forced' : 'approved';
}

const STATE_LABEL: Record<RowState, string> = {
  current: 'Up to date',
  forced: 'Forced · installing',
  approved: 'Waiting for PC',
  outdated: 'Update available',
  esp32: 'ESP32 · update on the board',
  unknown: 'No agent yet',
};

function ReleaseInfo({
  title,
  release,
  none,
}: {
  title: string;
  release: AgentRelease | null;
  none: string;
}) {
  return (
    <>
      <Label>{title}</Label>
      {release ? (
        <>
          <div className="mt-2 font-mono text-2xl font-semibold break-all text-black">
            v{release.version}
          </div>
          <div className="mt-1 text-xs text-neutral-500">
            {t('Built')} {formatLocalTime(release.built_at)} ·{' '}
            {(release.size / 1_048_576).toFixed(1)} MB
          </div>
          {release.notes && (
            <p className="mt-3 text-sm whitespace-pre-line text-neutral-700">{release.notes}</p>
          )}
        </>
      ) : (
        <p className="mt-2 text-sm text-neutral-500">{none}</p>
      )}
    </>
  );
}

/** Agent version manager: which version each site runs; owners approve updates per site. */
export function VersionsPage() {
  const qc = useQueryClient();
  const me = useMe();
  const isOwner = me.data?.role === 'owner';
  const q = useQuery({
    queryKey: VERSIONS_KEY,
    queryFn: api.agentVersions,
    refetchInterval: 30_000,
  });
  const refresh = () => qc.invalidateQueries({ queryKey: VERSIONS_KEY });
  const approve = useMutation({
    mutationFn: async (v: { sites: AgentVersionSite[]; force: boolean }) => {
      // Windows PCs and ESP32 boards get different releases.
      for (const esp32 of [false, true]) {
        const group = v.sites.filter((s) => isEsp32Agent(s.agent_version) === esp32);
        const release = esp32 ? q.data?.firmware : q.data?.latest;
        if (group.length > 0 && release)
          await api.approveUpdate(
            group.map((s) => s.id),
            release.version,
            v.force || esp32,
          );
      }
    },
    onSuccess: () => {
      setForcing(null);
      void refresh();
    },
  });
  /** Sites waiting for confirmation of a forced update. */
  const [forcing, setForcing] = useState<AgentVersionSite[] | null>(null);
  const cancel = useMutation({ mutationFn: api.cancelUpdate, onSuccess: refresh });

  if (q.isPending) return <LoadingBar />;
  if (q.isError) return <Alert>{errorMessage(q.error)}</Alert>;
  const { latest, firmware, sites } = q.data;
  // Boards have no popup to click: they are only updated with Force update.
  const outdated = sites.filter(
    (s) => rowState(s, q.data) === 'outdated' && !isEsp32Agent(s.agent_version),
  );
  const notForced = sites.filter((s) => ['outdated', 'approved'].includes(rowState(s, q.data)));
  const error = approve.error ?? cancel.error;

  return (
    <>
      <PageHeader title={t('Agent versions')} eyebrow={t('Version manager')}>
        {isOwner && notForced.length > 0 && (
          <Button variant="secondary" onClick={() => setForcing(notForced)}>
            {t('Force update all ({n})', { n: notForced.length })}
          </Button>
        )}
        {isOwner && outdated.length > 0 && (
          <Button
            disabled={approve.isPending}
            onClick={() => approve.mutate({ sites: outdated, force: false })}
          >
            {t('Update all ({n})', { n: outdated.length })}
          </Button>
        )}
      </PageHeader>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[300px_1fr]">
        <Card glow className="h-fit p-5">
          <ReleaseInfo
            title={t('Latest release')}
            release={latest}
            none={t('No installer has been published yet.')}
          />
          <div className="mt-5 border-t border-black/10 pt-4">
            <ReleaseInfo
              title={t('ESP32 firmware')}
              release={firmware}
              none={t('No firmware has been published yet.')}
            />
          </div>
          <p className="mt-5 border-t border-black/10 pt-4 text-xs text-neutral-500">
            {isOwner
              ? t(
                  'Update: the PC shows a popup and installs when someone there clicks Install now. Force update: the agent installs on its own within about a minute and restarts (agent 0.1.5 or newer).',
                )
              : t('Only company owners can approve updates.')}
          </p>
          {isOwner && (
            <p className="mt-2 text-xs text-neutral-500">
              {t(
                'ESP32 boards have only Force update. If the new firmware cannot connect, the board goes back to the old one.',
              )}
            </p>
          )}
        </Card>

        <div className="space-y-3">
          {error && <Alert>{errorMessage(error)}</Alert>}
          <Card className="overflow-x-auto">
            <table className="w-full">
              <thead className="border-b border-black/10">
                <tr>
                  <Th>{t('Site')}</Th>
                  <Th>{t('PC')}</Th>
                  <Th>{t('Version')}</Th>
                  <Th>{t('Update')}</Th>
                  {isOwner && <Th className="text-right">{t('Action')}</Th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-black/5">
                {sites.length === 0 && (
                  <tr>
                    <Td colSpan={5} className="py-8 text-center text-neutral-500">
                      {t('No sites yet.')}
                    </Td>
                  </tr>
                )}
                {sites.map((s, i) => {
                  const state = rowState(s, q.data);
                  const release = releaseFor(q.data, s.agent_version);
                  const esp32 = isEsp32Agent(s.agent_version);
                  return (
                    <tr key={s.id} className="stagger" style={staggerStyle(i)}>
                      <Td>
                        <Link
                          to={`/sites/${s.id}`}
                          className="font-medium text-black hover:underline"
                        >
                          {s.name}
                        </Link>
                        <div className="mt-1">
                          <SiteStatusBadge status={s.site_status} />
                        </div>
                      </Td>
                      <Td>
                        <div className="font-mono text-xs">{s.hostname ?? '—'}</div>
                        <div className="text-xs text-neutral-500">
                          {t('seen')} {timeAgo(s.last_heartbeat_at)}
                        </div>
                      </Td>
                      <Td className="font-mono">{s.agent_version ? `v${s.agent_version}` : '—'}</Td>
                      <Td>
                        <span
                          className={cx(
                            'font-mono text-[11px] tracking-wider uppercase',
                            state === 'current' && 'text-emerald-700',
                            state === 'outdated' && 'text-black',
                            state === 'approved' && 'text-neutral-700',
                            state === 'forced' && 'text-black',
                            state === 'esp32' && 'text-neutral-500',
                            state === 'unknown' && 'text-neutral-400',
                          )}
                        >
                          {t(STATE_LABEL[state])}
                          {(state === 'approved' || state === 'forced') &&
                            release &&
                            ` · v${release.version}`}
                        </span>
                        {state === 'forced' &&
                          s.agent_version &&
                          !esp32 &&
                          compareVersions(s.agent_version, FORCE_UPDATE_MIN_AGENT_VERSION) < 0 && (
                            <div className="mt-1 text-xs text-amber-700">
                              {t(
                                'v{version} cannot install on its own: the PC still shows the popup once.',
                                { version: s.agent_version },
                              )}
                            </div>
                          )}
                      </Td>
                      {isOwner && (
                        <Td className="text-right">
                          <div className="flex justify-end gap-1">
                            {state === 'outdated' && !esp32 && (
                              <Button
                                variant="secondary"
                                disabled={approve.isPending}
                                onClick={() => approve.mutate({ sites: [s], force: false })}
                              >
                                {t('Update')}
                              </Button>
                            )}
                            {(state === 'outdated' || state === 'approved') && (
                              <Button variant="ghost" onClick={() => setForcing([s])}>
                                {t('Force update')}
                              </Button>
                            )}
                            {(state === 'approved' || state === 'forced') && (
                              <Button
                                variant="ghost"
                                disabled={cancel.isPending}
                                onClick={() => cancel.mutate(s.id)}
                              >
                                {t('Cancel')}
                              </Button>
                            )}
                          </div>
                        </Td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </Card>
        </div>
      </div>
      <ConfirmModal
        open={forcing !== null}
        title={t('Force update now?')}
        message={
          forcing
            ? t(
                '{who}: the agent installs v{version} on its own within about a minute and restarts. Monitoring pauses for about a minute.',
                {
                  who:
                    forcing.length === 1
                      ? (forcing[0]?.name ?? '')
                      : t('{n} sites', { n: forcing.length }),
                  version: [
                    ...new Set(
                      forcing.map((s) => releaseFor(q.data, s.agent_version)?.version ?? ''),
                    ),
                  ].join(', v'),
                },
              )
            : ''
        }
        confirmLabel={t('Force update')}
        busy={approve.isPending}
        error={approve.isError ? errorMessage(approve.error) : null}
        onConfirm={() => forcing && approve.mutate({ sites: forcing, force: true })}
        onClose={() => setForcing(null)}
      />
    </>
  );
}
