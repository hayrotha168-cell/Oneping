import { z } from 'zod';
import type { AgentScanRequest } from './scan';
import { MAX_EVENT_BATCH, unixMsSchema, uuidSchema } from './common';
import type { DeviceType } from './common';

// POST /api/agent/register
export const registerRequestSchema = z.object({
  install_key: z.string().trim().min(1).max(64),
  hostname: z.string().trim().min(1).max(255),
  version: z.string().trim().min(1).max(64),
});
export type RegisterRequest = z.infer<typeof registerRequestSchema>;
export interface RegisterResponse {
  agent_id: string;
  /** Shown once. The server stores only its SHA-256 hash. */
  agent_token: string;
  site_id: string;
}

// GET /api/agent/config?v=<n>  (304 when n equals the current version)
export interface AgentConfigDevice {
  id: string;
  name: string;
  ip: string;
  type: DeviceType;
}
export interface AgentConfigResponse {
  version: number;
  /** Additive to PLAN.md §5: lets the agent UI show the site name. */
  site_name: string;
  settings: {
    /** Seconds between ping rounds. */
    interval: number;
    /** Ping timeout in milliseconds. */
    timeout: number;
    /** Consecutive failures before a device is DOWN. */
    threshold: number;
    /** Pings looked at for UNSTABLE (agents 0.1.11+). */
    unstable_window: number;
    /** Failures in that window that make a device UNSTABLE when it answers again; 0 = off. */
    unstable_fails: number;
  };
  /** Enabled devices only. */
  devices: AgentConfigDevice[];
}

// POST /api/agent/events
export const agentEventSchema = z.object({
  id: uuidSchema,
  device_id: uuidSchema,
  event: z.enum(['DOWN', 'UP', 'UNSTABLE']),
  latency_ms: z.number().int().nonnegative().nullable().optional(),
  downtime_sec: z.number().int().nonnegative().nullable().optional(),
  occurred_at: unixMsSchema,
});
export type AgentEvent = z.infer<typeof agentEventSchema>;

export const agentEventsRequestSchema = z.object({
  events: z.array(agentEventSchema).min(1).max(MAX_EVENT_BATCH),
});
export type AgentEventsRequest = z.infer<typeof agentEventsRequestSchema>;
export interface AgentEventsResponse {
  accepted: string[];
}

// POST /api/agent/heartbeat
export const heartbeatRequestSchema = z.object({
  statuses: z
    .array(
      z.object({
        device_id: uuidSchema,
        status: z.enum(['up', 'down', 'unstable', 'unknown']),
        latency_ms: z.number().int().nonnegative().nullable().optional(),
      }),
    )
    .max(5000),
  agent_version: z.string().trim().min(1).max(64),
  /** The PC's name and LAN IPv4 (agents 0.1.7+). */
  hostname: z.string().trim().min(1).max(255).nullish(),
  local_ip: z.ipv4().nullish(),
});
export type HeartbeatRequest = z.infer<typeof heartbeatRequestSchema>;
export interface HeartbeatResponse {
  ok: true;
  config_version: number;
  /** A network scan to run now (agents 0.1.5+); older agents ignore it. */
  scan: AgentScanRequest | null;
  /** A forced update waits: check for it now instead of in up to 10 minutes. */
  update_now: boolean;
  /** Restart now (agents 0.1.12+); sent once per restart. */
  restart: boolean;
  /** Warn on the PC, then shut it down (Windows agents 0.1.13+); sent once per day. */
  shutdown: boolean;
}
