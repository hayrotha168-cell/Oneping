import { z } from 'zod';
import { uuidSchema } from './common';
import type { SiteStatus } from './common';

/** Agents before this version ignore "force" and still ask the PC user first. */
export const FORCE_UPDATE_MIN_AGENT_VERSION = '0.1.5';

/** Compares dotted numeric versions ("0.1.10" > "0.1.9"). Missing parts count as 0. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.+-]/).map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split(/[.+-]/).map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}

/** The ESP32 agent (apps/agent-esp32) reports "<Windows version it matches>-esp32". */
export function isEsp32Agent(version: string | null | undefined): boolean {
  return !!version?.endsWith('-esp32');
}

/** The published Windows installer is newer than this agent and can be installed on it. */
export function canUpdateAgent(current: string, latest: string): boolean {
  return !isEsp32Agent(current) && compareVersions(current, latest) < 0;
}

/** /downloads/agent.json, written by `pnpm --filter @netwatch/agent release`. */
export interface AgentManifestFile {
  /** compact = ZIP with setup.exe + README; zip = both installers + README. */
  kind: 'exe' | 'msi' | 'compact' | 'zip';
  name: string;
  size: number;
  sha256: string;
  /** Tauri updater signature (minisign) of this file; set on the exe. */
  signature?: string;
}
export interface AgentManifest {
  version: string;
  api_url: string;
  built_at: number;
  notes?: string;
  files: AgentManifestFile[];
}

// GET /api/agent/update?current=<version>  (agent token; 204 = nothing to install)
/** Tauri updater "dynamic server" response. */
export interface AgentUpdateResponse {
  version: string;
  url: string;
  signature: string;
  notes: string;
  pub_date: string;
  /** Install at once without asking the PC user (agents 0.1.5+). */
  force?: boolean;
}

// GET /api/admin/agent-versions
export interface AgentRelease {
  version: string;
  notes: string;
  built_at: number;
  size: number;
}
export interface AgentVersionSite {
  id: string;
  name: string;
  site_status: SiteStatus;
  last_heartbeat_at: number | null;
  /** Version the site's agent last reported; null before its first heartbeat. */
  agent_version: string | null;
  hostname: string | null;
  /** The PC's LAN IPv4 (agents 0.1.7+). */
  local_ip: string | null;
  /** The site's internet IP, as the API sees the agent's heartbeats. */
  public_ip: string | null;
  /** Version an owner approved for this site; the agent offers it to the PC user. */
  update_to: string | null;
  /** The update is forced: the agent installs it on its own. */
  update_force: boolean;
}
export interface AgentVersionsResponse {
  /** Latest published installer; null when none is published. */
  latest: AgentRelease | null;
  sites: AgentVersionSite[];
}

// POST /api/admin/agent-updates  (owner)
export const approveUpdateSchema = z.object({
  site_ids: z.array(uuidSchema).min(1).max(500),
  version: z.string().trim().min(1).max(64),
  /** Install without the popup (agents 0.1.5+; older ones still ask). */
  force: z.boolean().optional(),
});
export type ApproveUpdateRequest = z.infer<typeof approveUpdateSchema>;
