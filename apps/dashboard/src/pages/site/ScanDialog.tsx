import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { SCAN_MIN_AGENT_VERSION, compareVersions, parseScanRange } from '@netwatch/shared';
import type { Scan, ScanHostResult, Site } from '@netwatch/shared';
import { api, errorMessage } from '../../lib/api';
import { formatLocalTime, timeAgo } from '../../lib/format';
import { Alert, Button, Input, Modal, Select, Td, Th, cx } from '../../components/ui';
import { useDeviceTypes } from '../../components/DeviceSettings';
import { useSiteInvalidation } from './DevicesTab';
import { t } from '../../lib/i18n';

/** Short labels for the ports the agent checks. */
const PORT_LABELS: Record<number, string> = {
  21: 'FTP',
  22: 'SSH',
  23: 'Telnet',
  53: 'DNS',
  80: 'HTTP',
  443: 'HTTPS',
  445: 'SMB',
  554: 'RTSP',
  3389: 'RDP',
  8000: '8000',
  8080: '8080',
  8291: 'Winbox',
  8443: '8443',
  9100: 'Print',
  37777: 'Dahua',
};

interface RowEdit {
  selected: boolean;
  name: string;
  type: string;
}

const scanKey = (siteId: string) => ['scan', siteId];

/** Devices → Scan network: the site's agent scans its LAN; found hosts can be added in one go. */
export function ScanDialog({
  site,
  open,
  onClose,
}: {
  site: Site;
  open: boolean;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const invalidate = useSiteInvalidation(site.id);
  const types = useDeviceTypes();
  const versions = useQuery({
    queryKey: ['agent-versions'],
    queryFn: api.agentVersions,
    enabled: open,
  });
  const agentVersion = versions.data?.sites.find((s) => s.id === site.id)?.agent_version ?? null;
  const tooOld = agentVersion !== null && compareVersions(agentVersion, SCAN_MIN_AGENT_VERSION) < 0;

  const latest = useQuery({
    queryKey: scanKey(site.id),
    queryFn: () => api.latestScan(site.id),
    enabled: open,
    refetchInterval: (q) =>
      q.state.data && (q.state.data.status === 'pending' || q.state.data.status === 'running')
        ? 3000
        : false,
  });
  const scan = latest.data ?? null;
  const busy = scan?.status === 'pending' || scan?.status === 'running';

  const [range, setRange] = useState('');
  const [rangeError, setRangeError] = useState<string | null>(null);
  const start = useMutation({
    mutationFn: () => api.startScan(site.id, range.trim() === '' ? null : range.trim()),
    onSuccess: (s) => {
      qc.setQueryData(scanKey(site.id), s);
      setEdits({});
    },
  });

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (range.trim() !== '') {
      const r = parseScanRange(range);
      if (!r.ok) {
        setRangeError(r.error);
        return;
      }
    }
    setRangeError(null);
    start.mutate();
  }

  // Per-row choices, keyed by IP; defaults come from the scan.
  const [edits, setEdits] = useState<Record<string, RowEdit>>({});
  const typeNames = useMemo(() => (types.data ?? []).map((dt) => dt.name), [types.data]);
  const matchType = (guess: string) =>
    typeNames.find((n) => n.toLowerCase() === guess.toLowerCase()) ??
    typeNames.find((n) => n.toLowerCase() === 'other') ??
    typeNames[0] ??
    'Other';
  const rowOf = (h: ScanHostResult): RowEdit =>
    edits[h.ip] ?? {
      selected: false,
      name: (h.name ?? `${h.type_guess} ${h.ip}`).slice(0, 120),
      type: matchType(h.type_guess),
    };
  const setRow = (h: ScanHostResult, patch: Partial<RowEdit>) =>
    setEdits((e) => ({ ...e, [h.ip]: { ...rowOf(h), ...patch } }));

  const hosts = scan?.status === 'done' ? scan.hosts : [];
  const newHosts = hosts.filter((h) => !h.device_id);
  const chosen = newHosts.filter((h) => rowOf(h).selected);
  const allChosen = newHosts.length > 0 && chosen.length === newHosts.length;

  const add = useMutation({
    mutationFn: async (list: ScanHostResult[]) => {
      for (const h of list) {
        const r = rowOf(h);
        await api.createDevice(site.id, { name: r.name.trim() || h.ip, ip: h.ip, type: r.type });
      }
      return list.length;
    },
    onSettled: () => {
      invalidate();
      void qc.invalidateQueries({ queryKey: scanKey(site.id) });
      setEdits({});
    },
  });

  return (
    <Modal
      title={t('Scan network')}
      open={open}
      onClose={onClose}
      wide="xl"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('Close')}
          </Button>
          {scan?.status === 'done' && (
            <Button
              disabled={chosen.length === 0 || add.isPending}
              onClick={() => add.mutate(chosen)}
            >
              {add.isPending
                ? t('Adding…')
                : chosen.length === 0
                  ? t('Add devices')
                  : chosen.length === 1
                    ? t('Add 1 device')
                    : t('Add {n} devices', { n: chosen.length })}
            </Button>
          )}
        </>
      }
    >
      <p className="text-sm text-neutral-500">
        {t(
          "The agent at this site pings every address, reads the PC's ARP table, and checks common ports to guess each device's type. Only private addresses are scanned.",
        )}
      </p>
      {tooOld && (
        <Alert tone="info">
          {t(
            "This site's agent is version {agent}. Scanning needs agent {min} or newer: update it on the Versions page first.",
            { agent: agentVersion ?? '', min: SCAN_MIN_AGENT_VERSION },
          )}
        </Alert>
      )}
      {!agentVersion && versions.isSuccess && (
        <Alert tone="info">{t('No agent has connected for this site yet.')}</Alert>
      )}

      <form className="flex flex-wrap items-start gap-2" onSubmit={submit} noValidate>
        <div className="min-w-[240px] flex-1">
          <Input
            value={range}
            onChange={(e) => setRange(e.target.value)}
            placeholder={t("Auto: the agent PC's network")}
            aria-label={t('Range to scan')}
            className="font-mono"
            spellCheck={false}
          />
          <p className={cx('mt-1 text-xs', rangeError ? 'text-red-600' : 'text-neutral-500')}>
            {rangeError ?? t('Or a range: 192.168.1.0/24, 192.168.1.10-50 (up to 1,024 addresses)')}
          </p>
        </div>
        <Button type="submit" disabled={busy || start.isPending || !agentVersion}>
          {busy ? t('Scanning…') : scan ? t('Scan again') : t('Start scan')}
        </Button>
      </form>
      {start.isError && <Alert>{errorMessage(start.error)}</Alert>}
      {latest.isError && <Alert>{errorMessage(latest.error)}</Alert>}

      {scan && <ScanStatusLine scan={scan} />}

      {scan?.status === 'done' && (
        <>
          {hosts.length === 0 ? (
            <p className="py-4 text-center text-sm text-neutral-500">
              {t('Nothing answered in this range.')}
            </p>
          ) : (
            <div className="max-h-[50vh] overflow-auto rounded-lg border border-black/10 bg-white">
              <table className="min-w-full divide-y divide-black/10 text-sm">
                <thead className="sticky top-0 z-10 bg-neutral-50">
                  <tr>
                    <Th className="w-8">
                      <input
                        type="checkbox"
                        aria-label={t('Select all new devices')}
                        checked={allChosen}
                        disabled={newHosts.length === 0}
                        onChange={(e) =>
                          setEdits((prev) => {
                            const next = { ...prev };
                            for (const h of newHosts)
                              next[h.ip] = { ...rowOf(h), selected: e.target.checked };
                            return next;
                          })
                        }
                      />
                    </Th>
                    <Th>IP</Th>
                    <Th>{t('Name')}</Th>
                    <Th>{t('Type')}</Th>
                    <Th>MAC</Th>
                    <Th>{t('Ports')}</Th>
                    <Th className="text-right">Ping</Th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-black/5">
                  {hosts.map((h) => {
                    const r = rowOf(h);
                    const added = h.device_id !== null;
                    return (
                      <tr key={h.ip} className={cx('align-middle', added && 'text-neutral-400')}>
                        <Td>
                          {!added && (
                            <input
                              type="checkbox"
                              aria-label={t('Add {ip}', { ip: h.ip })}
                              checked={r.selected}
                              onChange={(e) => setRow(h, { selected: e.target.checked })}
                            />
                          )}
                        </Td>
                        <Td className="font-mono text-xs whitespace-nowrap">
                          {h.ip}
                          {h.is_gateway && (
                            <span className="ml-1.5 rounded bg-black/5 px-1 py-0.5 text-[10px] text-neutral-600 uppercase">
                              {t('gateway')}
                            </span>
                          )}
                        </Td>
                        <Td>
                          {added ? (
                            <span className="font-mono text-[11px] uppercase">
                              {t('Already added')}
                            </span>
                          ) : (
                            <Input
                              value={r.name}
                              maxLength={120}
                              aria-label={t('Name for {ip}', { ip: h.ip })}
                              onChange={(e) => setRow(h, { name: e.target.value, selected: true })}
                              className="h-8 min-w-[160px] py-1"
                            />
                          )}
                        </Td>
                        <Td>
                          {added ? (
                            h.type_guess
                          ) : (
                            <div>
                              <Select
                                value={r.type}
                                aria-label={t('Type for {ip}', { ip: h.ip })}
                                onChange={(e) =>
                                  setRow(h, { type: e.target.value, selected: true })
                                }
                                className="h-8 py-1"
                              >
                                {[...new Set([...typeNames, r.type])].map((name) => (
                                  <option key={name} value={name}>
                                    {name}
                                  </option>
                                ))}
                              </Select>
                              {r.type.toLowerCase() !== h.type_guess.toLowerCase() && (
                                <p className="mt-0.5 text-[11px] text-neutral-500">
                                  Looks like: {h.type_guess}
                                </p>
                              )}
                            </div>
                          )}
                        </Td>
                        <Td className="font-mono text-xs whitespace-nowrap">{h.mac ?? '—'}</Td>
                        <Td className="text-xs">
                          {h.ports.length === 0 ? (
                            '—'
                          ) : (
                            <span className="flex flex-wrap gap-1">
                              {h.ports.map((p) => (
                                <span
                                  key={p}
                                  title={`TCP ${p}`}
                                  className="rounded bg-black/5 px-1.5 py-0.5 font-mono text-[11px] text-neutral-700"
                                >
                                  {PORT_LABELS[p] ?? p}
                                </span>
                              ))}
                            </span>
                          )}
                        </Td>
                        <Td className="text-right font-mono text-xs whitespace-nowrap">
                          {h.latency_ms === null ? (
                            <span
                              title={t('Did not answer ping; found through ARP or an open port')}
                            >
                              {t('no ping')}
                            </span>
                          ) : (
                            `${h.latency_ms} ms`
                          )}
                        </Td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {add.isSuccess && (
            <Alert tone="success">
              {t('Added {n} device(s). The agent starts pinging them within a minute.', {
                n: add.data,
              })}
            </Alert>
          )}
          {add.isError && <Alert>{errorMessage(add.error)}</Alert>}
        </>
      )}
    </Modal>
  );
}

function ScanStatusLine({ scan }: { scan: Scan }) {
  const where = scan.network ?? scan.range ?? t("the agent PC's network");
  const line =
    scan.status === 'pending'
      ? t('Waiting for the agent to start the scan (it checks in about once a minute)…')
      : scan.status === 'running'
        ? t('Scanning {where}… usually under a minute.', { where })
        : scan.status === 'done'
          ? `${t('Found {n} device(s) on {where}', { n: scan.hosts.length, where })} · ${
              scan.finished_at ? formatLocalTime(scan.finished_at) : ''
            } (${scan.finished_at ? timeAgo(scan.finished_at) : ''})`
          : null;
  if (scan.status === 'failed') return <Alert>{scan.error ?? t('The scan failed.')}</Alert>;
  return (
    <p className="flex items-center gap-2 font-mono text-xs text-neutral-600">
      {(scan.status === 'pending' || scan.status === 'running') && (
        <span className="ping-ring h-1.5 w-1.5 rounded-full bg-black text-black" />
      )}
      {line}
    </p>
  );
}
