import type { AgentManifest, FirmwareManifest } from '@netwatch/shared';

/**
 * The published agent installer, read from the dashboard's static assets
 * (/downloads/agent.json, staged by the agent's release script and shipped with each deploy).
 * An object so tests can replace `latest`.
 */
export const releases = {
  async latest(env: Env): Promise<AgentManifest | null> {
    try {
      const res = await env.ASSETS.fetch('https://assets.local/downloads/agent.json');
      if (!res.ok) return null;
      const body: AgentManifest = await res.json();
      return typeof body.version === 'string' && Array.isArray(body.files) ? body : null;
    } catch {
      return null;
    }
  },

  /** The published ESP32 firmware (/downloads/firmware.json). */
  async firmware(env: Env): Promise<FirmwareManifest | null> {
    try {
      const res = await env.ASSETS.fetch('https://assets.local/downloads/firmware.json');
      if (!res.ok) return null;
      const body: FirmwareManifest = await res.json();
      return typeof body.version === 'string' && Array.isArray(body.files) ? body : null;
    } catch {
      return null;
    }
  },
};

/** Download URL of a manifest file; ?v= busts the edge cache when a new build replaces it. */
export function downloadUrl(env: Env, file: { name: string; sha256: string }): string {
  return `${env.APP_URL}/downloads/${encodeURIComponent(file.name)}?v=${file.sha256.slice(0, 12)}`;
}
