import type { DeviceStatus, DeviceType, EventType, SiteStatus } from '@netwatch/shared';

// Secrets are not in wrangler.toml, so `wrangler types` does not generate them.
declare global {
  interface Env {
    /** Secret. Empty string disables Telegram sending. */
    TELEGRAM_BOT_TOKEN: string;
    /** Secret used to sign admin session JWTs. */
    JWT_SECRET: string;
  }
}

export interface AgentContext {
  id: string;
  site_id: string;
}

export type AppEnv = {
  Bindings: Env;
  Variables: {
    agent: AgentContext;
    adminId: string;
  };
};

export interface SiteRow {
  id: string;
  name: string;
  install_key: string;
  telegram_chat_id: string | null;
  ping_interval_sec: number;
  ping_timeout_ms: number;
  fail_threshold: number;
  config_version: number;
  last_heartbeat_at: number | null;
  site_status: SiteStatus;
  created_at: number;
}

export interface DeviceRow {
  id: string;
  site_id: string;
  name: string;
  ip: string;
  type: DeviceType;
  enabled: number;
  status: DeviceStatus;
  latency_ms: number | null;
  last_seen_at: number | null;
  created_at: number;
}

export interface EventInsert {
  id: string;
  device_id: string | null;
  event: EventType;
  latency_ms: number | null;
  downtime_sec: number | null;
  occurred_at: number;
}
