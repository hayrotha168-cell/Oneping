import { z } from 'zod';
import { uuidSchema } from './common';
import type { SiteStatus } from './common';

/** Agents before this version ignore "force" and still ask the PC user first. */
export const FORCE_UPDATE_MIN_AGENT_VERSION = '0.1.5';

/** Agents from this version restart when the dashboard asks for it or at the daily time. */
export const RESTART_MIN_AGENT_VERSION = '0.1.12';
/** A restart the agent did not pick up within this time is dropped. */
export const RESTART_REQUEST_TTL_MS = 10 * 60 * 1000;
/** Windows agents from this version shut the PC down at the site's daily time. */
export const SHUTDOWN_MIN_AGENT_VERSION = '0.1.13';
/** ESP32 boards from this version install firmware from the dashboard. */
export const ESP32_UPDATE_MIN_AGENT_VERSION = '0.1.12';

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

/** The release is newer than this agent, made for its kind (Windows or ESP32), and installable on it. */
export function canUpdateAgent(current: string, latest: string): boolean {
  if (isEsp32Agent(current) !== isEsp32Agent(latest)) return false;
  if (isEsp32Agent(current) && compareVersions(current, ESP32_UPDATE_MIN_AGENT_VERSION) < 0)
    return false;
  return compareVersions(current, latest) < 0;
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

/** /downloads/firmware.json, written by apps/agent-esp32/scripts/release.mjs. */
export interface FirmwareManifest {
  version: string;
  built_at: number;
  notes?: string;
  /** One image per board; `board` is what the board sends (UPDATE_BOARD in src/board.h). */
  files: {
    board: string;
    name: string;
    size: number;
    sha256: string;
    /** The full image for a new board (written at 0x0 over USB); boards never fetch it. */
    factory?: { name: string; size: number; sha256: string };
  }[];
}

// GET /api/agent/update?current=<version>[&board=<ESP32 board>]  (agent token; 204 = nothing to install)
/** Tauri updater "dynamic server" response. */
export interface AgentUpdateResponse {
  version: string;
  url: string;
  signature: string;
  notes: string;
  pub_date: string;
  /** Install at once without asking the PC user (agents 0.1.5+). */
  force?: boolean;
  /** ESP32 firmware only: checked by the board before it starts the new image. */
  size?: number;
  sha256?: string;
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
  /** Latest published ESP32 firmware; `size` is the biggest image. */
  firmware: AgentRelease | null;
  sites: AgentVersionSite[];
}

/** The published release for this agent's kind: Windows installer or ESP32 firmware. */
export function releaseFor(
  data: Pick<AgentVersionsResponse, 'latest' | 'firmware'>,
  agentVersion: string | null,
): AgentRelease | null {
  return (isEsp32Agent(agentVersion) ? data.firmware : data.latest) ?? null;
}

// POST /api/admin/agent-updates  (owner)
export const approveUpdateSchema = z.object({
  site_ids: z.array(uuidSchema).min(1).max(500),
  version: z.string().trim().min(1).max(64),
  /** Install without the popup (agents 0.1.5+; older ones still ask). */
  force: z.boolean().optional(),
});
export type ApproveUpdateRequest = z.infer<typeof approveUpdateSchema>;
