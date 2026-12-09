// Mirrors `StatusView` in src-tauri/src/state.rs.
export type DeviceStatus = 'up' | 'down' | 'unknown';

export interface DeviceView {
  id: string;
  name: string;
  ip: string;
  type: string;
  status: DeviceStatus;
  latency_ms: number | null;
}

export interface StatusView {
  registered: boolean;
  version: string;
  api_url: string | null;
  site_id: string | null;
  site_name: string | null;
  config_version: number | null;
  connection: {
    api_connected: boolean;
    unauthorized: boolean;
    last_sync_at: number | null;
    last_error: string | null;
  };
  pending_events: number;
  devices: DeviceView[];
  /** Set after the agent reset itself (site deleted or agent removed). */
  notice: string | null;
  last_api_url: string | null;
}
