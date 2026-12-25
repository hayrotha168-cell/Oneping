import { z } from 'zod';
import {
  deviceAddressSchema,
  deviceTypeSchema,
  eventTypeSchema,
  unixMsSchema,
  uuidSchema,
} from './common';
import type { DeviceStatus, DeviceType, EventType, SiteStatus } from './common';

// Sites
const telegramChatId = z
  .string()
  .trim()
  .regex(/^-?\d+$|^@[A-Za-z0-9_]{5,}$/, 'Telegram chat ID must be numeric or @channelname')
  .nullable();

/** Local time of day (Asia/Phnom_Penh), 24-hour HH:MM. */
export const reportTimeSchema = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a 24-hour time such as 08:00');

export const siteSettingsSchema = z.object({
  ping_interval_sec: z.number().int().min(5).max(3600),
  ping_timeout_ms: z.number().int().min(100).max(10_000),
  fail_threshold: z.number().int().min(1).max(20),
  /** UNSTABLE: at least `unstable_fails` failures (0 = off) in the last `unstable_window` pings. */
  unstable_window: z.number().int().min(2).max(20),
  unstable_fails: z.number().int().min(0).max(20),
  /** Alert log: DOWN/UP and site offline/online messages. */
  telegram_chat_id: telegramChatId,
  /** Daily PDF report; null turns the report off. */
  telegram_report_chat_id: telegramChatId,
  report_time: reportTimeSchema,
  /** Telegram alert when the agent goes offline and comes back (the status changes either way). */
  offline_alert: z.boolean(),
  /** Daily agent restart at this Phnom Penh time; null = off (agents 0.1.12+). */
  auto_restart_time: reportTimeSchema.nullable(),
  /** Daily shutdown of the agent's PC at this Phnom Penh time; null = off (Windows agents 0.1.13+). */
  auto_shutdown_time: reportTimeSchema.nullable(),
});

/** Map pin (WGS84). Both null clears it; latitude and longitude always travel together. */
export const siteLocationSchema = z.object({
  latitude: z.number().min(-90).max(90).nullable(),
  longitude: z.number().min(-180).max(180).nullable(),
});
export type SiteLocation = z.infer<typeof siteLocationSchema>;

const locationPaired = (v: { latitude?: number | null; longitude?: number | null }) =>
  (v.latitude ?? null) === null ? (v.longitude ?? null) === null : (v.longitude ?? null) !== null;
const LOCATION_PAIR_MESSAGE = {
  message: 'Set both latitude and longitude, or neither',
  path: ['latitude'],
};

export const createSiteRequestSchema = siteSettingsSchema
  .partial()
  .extend({ name: z.string().trim().min(1).max(120) })
  .extend(siteLocationSchema.partial().shape)
  /** Copy the company's default devices into the new site (default true). */
  .extend({ add_default_devices: z.boolean().optional() })
  .refine(locationPaired, LOCATION_PAIR_MESSAGE);
export type CreateSiteRequest = z.infer<typeof createSiteRequestSchema>;

export const updateSiteRequestSchema = siteSettingsSchema
  .extend({ name: z.string().trim().min(1).max(120) })
  .extend(siteLocationSchema.shape)
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'No fields to update')
  .refine(
    (v) =>
      v.unstable_fails === undefined ||
      v.unstable_window === undefined ||
      v.unstable_fails <= v.unstable_window,
    { message: 'Unstable fails cannot be more than the pings checked', path: ['unstable_fails'] },
  )
  .refine(
    (v) => (v.latitude === undefined) === (v.longitude === undefined) && locationPaired(v),
    LOCATION_PAIR_MESSAGE,
  );
export type UpdateSiteRequest = z.infer<typeof updateSiteRequestSchema>;

export interface Site {
  id: string;
  company_id: string;
  name: string;
  install_key: string;
  telegram_chat_id: string | null;
  telegram_report_chat_id: string | null;
  /** HH:MM in Asia/Phnom_Penh; the report covers the 24 hours before it. */
  report_time: string;
  /** End of the period of the last report the cron sent. */
  last_report_at: number | null;
  /** Telegram alert when the agent goes offline / back online. */
  offline_alert: boolean;
  auto_restart_time: string | null;
  auto_shutdown_time: string | null;
  /** When a user asked for a restart the agent has not picked up yet. */
  agent_restart_at: number | null;
  ping_interval_sec: number;
  ping_timeout_ms: number;
  fail_threshold: number;
  unstable_window: number;
  unstable_fails: number;
  config_version: number;
  last_heartbeat_at: number | null;
  site_status: SiteStatus;
  /** Agent version an owner approved for this site (see /api/admin/agent-versions). */
  agent_update_to: string | null;
  latitude: number | null;
  longitude: number | null;
  /** When the logo was last changed (versions its URL); null = no logo. */
  logo_updated_at: number | null;
  created_at: number;
}

// Devices
export const createDeviceRequestSchema = z.object({
  name: z.string().trim().min(1).max(120),
  /** IPv4/IPv6 address or host name (the field keeps its name for the API contract). */
  ip: deviceAddressSchema,
  type: deviceTypeSchema,
  enabled: z.boolean().optional(),
});
export type CreateDeviceRequest = z.infer<typeof createDeviceRequestSchema>;

export const updateDeviceRequestSchema = createDeviceRequestSchema
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'No fields to update');
export type UpdateDeviceRequest = z.infer<typeof updateDeviceRequestSchema>;

export interface Device {
  id: string;
  site_id: string;
  name: string;
  ip: string;
  type: DeviceType;
  enabled: boolean;
  status: DeviceStatus;
  latency_ms: number | null;
  last_seen_at: number | null;
  created_at: number;
}

// GET /api/admin/overview
export interface OverviewSite {
  id: string;
  name: string;
  site_status: SiteStatus;
  last_heartbeat_at: number | null;
  devices_total: number;
  devices_up: number;
  devices_down: number;
  devices_unknown: number;
  latitude: number | null;
  longitude: number | null;
  logo_updated_at: number | null;
}
export interface OverviewResponse {
  sites: OverviewSite[];
}

// GET /api/admin/events
export const eventsQuerySchema = z.object({
  site_id: uuidSchema.optional(),
  device_id: uuidSchema.optional(),
  event: eventTypeSchema.optional(),
  from: z.coerce.number().pipe(unixMsSchema).optional(),
  to: z.coerce.number().pipe(unixMsSchema).optional(),
  page: z.coerce.number().int().min(1).default(1),
  page_size: z.coerce.number().int().min(1).max(500).default(50),
});
export type EventsQuery = z.infer<typeof eventsQuerySchema>;

export interface EventRow {
  id: string;
  site_id: string;
  site_name: string | null;
  device_id: string | null;
  device_name: string | null;
  device_ip: string | null;
  device_type: DeviceType | null;
  event: EventType;
  latency_ms: number | null;
  downtime_sec: number | null;
  occurred_at: number;
  received_at: number;
}
export interface EventsResponse {
  items: EventRow[];
  total: number;
  page: number;
  page_size: number;
}

export interface ApiError {
  error: string;
  issues?: unknown;
}

// GET /api/admin/reports/export
export const EXPORT_FORMATS = ['csv', 'xlsx'] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

export const exportQuerySchema = z.object({
  site_id: uuidSchema.optional(),
  device_id: uuidSchema.optional(),
  /** Additive to PLAN.md: narrows the Events sheet like the events table does. Summary ignores it. */
  event: eventTypeSchema.optional(),
  from: z.coerce.number().pipe(unixMsSchema).optional(),
  to: z.coerce.number().pipe(unixMsSchema).optional(),
  format: z.enum(EXPORT_FORMATS).default('csv'),
  /** CSV holds one table: `events` (default) or `summary`. XLSX always has both sheets. */
  sheet: z.enum(['events', 'summary']).default('events'),
});
export type ExportQuery = z.infer<typeof exportQuerySchema>;

/** Max rows in the Events sheet of one export. */
export const MAX_EXPORT_ROWS = 100_000;

// Site logos: PUT /api/admin/sites/:id/logo (raw image body), GET (image), DELETE
export const LOGO_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
export type LogoType = (typeof LOGO_TYPES)[number];
/** The dashboard resizes logos to 256 px before uploading, so this is generous. */
export const LOGO_MAX_BYTES = 200 * 1024;

// Device types: GET/POST /api/admin/device-types, PATCH/DELETE /api/admin/device-types/:name (owner)
export const deviceTypeRequestSchema = z.object({ name: deviceTypeSchema });
export type DeviceTypeRequest = z.infer<typeof deviceTypeRequestSchema>;
export interface DeviceTypeInfo {
  name: string;
  /** Devices (all sites) plus default devices using it; a type in use cannot be removed. */
  device_count: number;
}

// Default devices for new sites: GET / PUT /api/admin/default-devices (PUT owner, replaces the list)
export const MAX_DEFAULT_DEVICES = 50;
export const defaultDeviceSchema = z.object({
  name: z.string().trim().min(1).max(120),
  ip: deviceAddressSchema,
  type: deviceTypeSchema,
});
export const defaultDevicesRequestSchema = z.object({
  devices: z
    .array(defaultDeviceSchema)
    .max(MAX_DEFAULT_DEVICES)
    .refine((list) => new Set(list.map((d) => d.ip)).size === list.length, {
      message: 'Each address can only be listed once',
    }),
});
export type DefaultDevicesRequest = z.infer<typeof defaultDevicesRequestSchema>;
export interface DefaultDevice {
  id: string;
  name: string;
  ip: string;
  type: string;
}

/** Which of a site's two Telegram groups: the alert log or the daily report. */
export const telegramGroupKindSchema = z.enum(['alerts', 'report']);
export type TelegramGroupKind = z.infer<typeof telegramGroupKindSchema>;
export const telegramDisconnectRequestSchema = z.object({ kind: telegramGroupKindSchema });

export interface TelegramGroupInfo {
  connected: boolean;
  /** The group's name ("Group → # Topic" when it goes to a topic); null when set by chat ID. */
  title: string | null;
}

/** GET /api/admin/sites/:id/telegram: how to link the site's groups from Telegram. */
export interface TelegramLinkInfo {
  /** Sent in the group as "/connect <code>" or "/report <code>". */
  code: string;
  bot_username: string | null;
  /** False when the bot cannot receive messages here (no token, or not on https, e.g. local dev). */
  webhook_ready: boolean;
  alerts: TelegramGroupInfo;
  report: TelegramGroupInfo;
  /** Device types whose alerts go to a forum topic ("/topic <code> <type>" sent in the topic). */
  topics: TelegramTopicInfo[];
}

export interface TelegramTopicInfo {
  device_type: string;
  chat_title: string | null;
  topic_name: string | null;
}

// POST /api/admin/sites/:id/devices/delete  — several devices at once
export const deleteDevicesRequestSchema = z.object({
  device_ids: z.array(uuidSchema).min(1).max(2000),
});
export type DeleteDevicesRequest = z.infer<typeof deleteDevicesRequestSchema>;
export interface DeleteDevicesResponse {
  deleted: number;
}

// POST /api/admin/sites/:id/agent/disconnect
export interface AgentDisconnectResponse {
  /** Agents disconnected (0 when the site had none). */
  disconnected: number;
}
