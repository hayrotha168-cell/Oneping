import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { compareVersions } from '@netwatch/shared';
import { api } from '../lib/api';
import { cx } from './ui';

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
  const latest = q.data?.latest?.version;
  if (!q.data) return null;
  if (!site?.agent_version) {
    return (
      <span className="font-mono text-xs text-neutral-400">{compact ? '—' : 'No agent yet'}</span>
    );
  }
  const behind = !!latest && compareVersions(site.agent_version, latest) < 0;
  const updating = behind && site.update_to === latest;
  return (
    <Link
      to="/versions"
      onClick={(e) => e.stopPropagation()}
      title={site.hostname ? `PC: ${site.hostname}` : undefined}
      className="inline-flex items-center gap-1.5 font-mono text-xs whitespace-nowrap text-neutral-600 hover:text-black"
    >
      {compact ? `v${site.agent_version}` : `Agent v${site.agent_version}`}
      {behind && (
        <span
          className={cx(
            'rounded px-1.5 py-0.5 text-[10px] tracking-wide uppercase',
            updating ? 'bg-black text-white' : 'bg-amber-500/15 text-amber-800',
          )}
        >
          {updating ? (site.update_force ? 'Forced' : 'Updating') : `v${latest} available`}
        </span>
      )}
    </Link>
  );
}
