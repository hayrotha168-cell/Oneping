import { useQuery } from '@tanstack/react-query';
import { DOWNLOADS_PATH, fetchAgentRelease, fetchFirmwareRelease } from '../lib/api';
import type { AgentRelease } from '../lib/api';
import { formatLocalTime } from '../lib/format';
import { Card, Label, cx, linkButtonCls } from './ui';
import { t } from '../lib/i18n';

export function useAgentRelease() {
  return useQuery({
    queryKey: ['agent-release'],
    queryFn: fetchAgentRelease,
    staleTime: 5 * 60_000,
  });
}

/** The hash query keeps the edge cache from serving an older build under the same name. */
const fileUrl = (f: { name: string; sha256: string }) =>
  `${DOWNLOADS_PATH}/${f.name}?v=${f.sha256.slice(0, 12)}`;

function formatSize(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function DownloadIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      aria-hidden="true"
      className={cx('h-3.5 w-3.5', className)}
    >
      <path d="M8 2v8m0 0L4.5 6.5M8 10l3.5-3.5M2.5 13.5h11" strokeLinecap="round" />
    </svg>
  );
}

/**
 * Header shortcut to the compact ZIP (setup.exe + README); the setup.exe for releases built
 * before the ZIP existed. Hidden until an installer is published.
 */
export function AgentDownloadButton({ compact = false }: { compact?: boolean }) {
  const release = useAgentRelease();
  const file =
    release.data?.files.find((f) => f.kind === 'compact') ??
    release.data?.files.find((f) => f.kind === 'exe');
  if (!release.data || !file) return null;
  return (
    <a
      href={fileUrl(file)}
      download
      title={t('OnePing Agent {version} for Windows, ZIP ({size})', {
        version: release.data.version,
        size: formatSize(file.size),
      })}
      className={cx(linkButtonCls, compact && 'px-2.5 py-1 font-mono text-xs tracking-wider')}
    >
      <DownloadIcon />
      {compact ? 'AGENT' : t('Download agent')}
    </a>
  );
}

/** Full download panel for the Install tab. */
export function AgentDownloadCard() {
  const release = useAgentRelease();
  return (
    <Card glow className="overflow-hidden p-5">
      <div className="flex items-center justify-between gap-3">
        <div>
          <Label>{t('Windows agent')}</Label>
          <h3 className="mt-1 text-lg font-semibold text-black">
            OnePing Agent
            {release.data && (
              <span className="ml-2 font-mono text-sm font-normal text-neutral-600">
                v{release.data.version}
              </span>
            )}
          </h3>
        </div>
        <MonitorGlyph />
      </div>

      {release.isPending && <p className="mt-4 text-sm text-neutral-500">{t('Checking…')}</p>}
      {release.isSuccess && !release.data && (
        <p className="mt-4 text-sm text-neutral-600">
          {t('No installer published yet. Run')}{' '}
          <code className="font-mono text-neutral-800">pnpm --filter @netwatch/agent release</code>{' '}
          {t('and redeploy.')}
        </p>
      )}
      {release.data && <ReleaseFiles release={release.data} />}
    </Card>
  );
}

function ReleaseFiles({ release }: { release: AgentRelease }) {
  const label = {
    exe: t('Setup (.exe) — recommended'),
    msi: t('MSI — for IT / Group Policy'),
    compact: t('Compact ZIP — setup + instructions'),
    zip: t('Full ZIP — both installers + instructions'),
  };
  return (
    <>
      <div className="mt-4 space-y-2">
        {release.files.map((f, i) => (
          <a
            key={f.name}
            href={fileUrl(f)}
            download
            className={cx(
              'group flex items-center gap-3 rounded-lg border px-3 py-2.5 transition-all duration-200',
              i === 0
                ? 'border-black bg-black text-white hover:shadow-[0_0_32px_rgb(0_0_0/0.18)]'
                : 'border-black/15 text-neutral-800 hover:border-black/50 hover:bg-black/[0.05]',
            )}
          >
            <DownloadIcon className="h-4 w-4 transition-transform duration-200 group-hover:translate-y-0.5" />
            <span className="flex-1 text-sm font-medium">{label[f.kind]}</span>
            <span className="font-mono text-xs opacity-60">{formatSize(f.size)}</span>
          </a>
        ))}
      </div>
      <dl className="mt-4 space-y-1 font-mono text-[11px] text-neutral-500">
        <div className="flex gap-2">
          <dt>API</dt>
          <dd className="text-neutral-700">{release.api_url}</dd>
        </div>
        <div className="flex gap-2">
          <dt>{t('BUILT')}</dt>
          <dd className="text-neutral-700">{formatLocalTime(release.built_at)}</dd>
        </div>
        {release.files[0] && (
          <div className="flex gap-2" title={t('SHA-256 of the setup.exe')}>
            <dt>SHA256</dt>
            <dd className="truncate text-neutral-600">{release.files[0].sha256}</dd>
          </div>
        )}
      </dl>
    </>
  );
}

/** SCREEN_PANEL in the firmware's board.h. */
const PANELS = ['EK79007', 'JD9165 V1', 'JD9165 V2'];

/** "esp32-p4-panel2" (UPDATE_BOARD in the firmware's board.h) as people know the board. */
function describeBoard(board: string): { name: string; panel?: string } {
  const p4 = /^esp32-p4(-v1)?-panel(\d)$/.exec(board);
  if (!p4) return { name: board.toUpperCase() };
  return { name: p4[1] ? 'ESP32-P4 v1.x' : 'ESP32-P4 v3.x', panel: PANELS[Number(p4[2])] };
}

/** ESP32 firmware files for the Install tab. Hidden until firmware is published. */
export function FirmwareDownloadCard() {
  const release = useQuery({
    queryKey: ['firmware-release'],
    queryFn: fetchFirmwareRelease,
    staleTime: 5 * 60_000,
  });
  if (!release.data) return null;
  return (
    <Card glow className="overflow-hidden p-5">
      <Label>{t('ESP32 firmware')}</Label>
      <h3 className="mt-1 font-mono text-sm text-neutral-600">v{release.data.version}</h3>
      <ul className="mt-3 divide-y divide-black/10">
        {release.data.files.map((f) => {
          const { name, panel } = describeBoard(f.board);
          return (
            <li key={f.board} className="py-3">
              <p className="text-sm font-medium text-black">{name}</p>
              {panel && (
                <p className="text-xs text-neutral-500">{t('Screen {panel}', { panel })}</p>
              )}
              <div className="mt-2 grid grid-cols-2 gap-2">
                <FirmwareLink file={f} label={t('Update file')} />
                {f.factory && <FirmwareLink file={f.factory} label={t('New board file')} />}
              </div>
            </li>
          );
        })}
      </ul>
      <p className="text-xs text-neutral-500">
        {t("Update file: upload it on the board's own web page, under Firmware.")}
      </p>
      <p className="mt-1.5 text-xs text-neutral-500">
        {t(
          'New board file: write it over USB at address 0x0. It erases the site and password saved on the board.',
        )}
      </p>
    </Card>
  );
}

function FirmwareLink({
  file,
  label,
}: {
  file: { name: string; size: number; sha256: string };
  label: string;
}) {
  return (
    <a
      href={fileUrl(file)}
      download
      className="group flex items-start gap-2 rounded-lg border border-black/15 px-2.5 py-2 text-neutral-800 transition-all duration-200 hover:border-black/50 hover:bg-black/[0.05]"
    >
      <DownloadIcon className="mt-0.5 shrink-0" />
      <span className="min-w-0 text-xs font-medium">
        {label}
        <span className="block font-mono font-normal opacity-60">{formatSize(file.size)}</span>
      </span>
    </a>
  );
}

function MonitorGlyph() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.25"
      aria-hidden="true"
      className="h-8 w-8 text-black/70"
    >
      <rect x="3" y="4" width="18" height="12" rx="1.5" />
      <path d="M8 20h8M12 16v4M7 12l2.5-3 2.5 2 2.5-3.5L17 10" strokeLinecap="round" />
    </svg>
  );
}
