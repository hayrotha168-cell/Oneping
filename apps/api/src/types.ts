import type { DeviceStatus, DeviceType, EventType, Role, SiteStatus } from '@netwatch/shared';

// Secrets are not in wrangler.toml, so `wrangler types` does not generate them.
declare global {
  interface Env {
    /** Secret. Empty string disables Telegram sending. */
    TELEGRAM_BOT_TOKEN: string;
    /** Secret used to sign session JWTs. */
    JWT_SECRET: string;
    /** Secret of the Google OAuth client. Empty disables Google sign-in. */
    GOOGLE_CLIENT_SECRET?: string;
    /** "1" enables POST /api/auth/dev (local development and tests only). */
    DEV_LOGIN?: string;
  }
}

export interface AgentContext {
  id: string;
  site_id: string;
}

/** The signed-in dashboard user, loaded fresh from D1 on every request. */
export interface SessionUser {
  id: string;
  company_id: string;
  role: Role;
}

export type AppEnv = {
  Bindings: Env;
  Variables: {
    agent: AgentContext;
    user: SessionUser;
  };
};

export interface SiteRow {
  id: string;
  company_id: string;
  name: string;
  install_key: string;
  telegram_chat_id: string | null;
  telegram_report_chat_id: string | null;
  /** Forum topic of the alert log / report chat; null = the group itself. */
  telegram_thread_id: number | null;
  telegram_report_thread_id: number | null;
  telegram_link_code: string | null;
  telegram_chat_title: string | null;
  telegram_report_chat_title: string | null;
  report_time: string;
  last_report_at: number | null;
  ping_interval_sec: number;
  ping_timeout_ms: number;
  fail_threshold: number;
  config_version: number;
  last_heartbeat_at: number | null;
  site_status: SiteStatus;
  agent_update_to: string | null;
  agent_update_force: number;
  agent_updating_until: number | null;
  offline_alert: number;
  agent_restart_at: number | null;
  auto_restart_time: string | null;
  last_auto_restart_at: number | null;
  auto_shutdown_time: string | null;
  last_auto_shutdown_at: number | null;
  agent_shutdown_at: number | null;
  unstable_window: number;
  unstable_fails: number;
  latitude: number | null;
  longitude: number | null;
  logo_updated_at: number | null;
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
