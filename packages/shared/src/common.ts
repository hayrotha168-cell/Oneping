import { z } from 'zod';

export const DEVICE_TYPES = ['router', 'switch', 'ap', 'nvr', 'camera', 'server', 'other'] as const;
export type DeviceType = (typeof DEVICE_TYPES)[number];

export const EVENT_TYPES = ['DOWN', 'UP', 'SITE_OFFLINE', 'SITE_ONLINE'] as const;
export type EventType = (typeof EVENT_TYPES)[number];

export const DEVICE_STATUSES = ['up', 'down', 'unknown'] as const;
export type DeviceStatus = (typeof DEVICE_STATUSES)[number];

export const SITE_STATUSES = ['online', 'offline', 'unknown'] as const;
export type SiteStatus = (typeof SITE_STATUSES)[number];

export const DISPLAY_TIME_ZONE = 'Asia/Phnom_Penh';

/** Max events accepted in one POST /api/agent/events batch. */
export const MAX_EVENT_BATCH = 500;

/** A site with no heartbeat for this long is reported offline. */
export const SITE_OFFLINE_AFTER_MS = 3 * 60 * 1000;

export const uuidSchema = z.uuid();
export const ipSchema = z.union([z.ipv4(), z.ipv6()]);
export const deviceTypeSchema = z.enum(DEVICE_TYPES);
export const eventTypeSchema = z.enum(EVENT_TYPES);
/** Unix epoch milliseconds (UTC). */
export const unixMsSchema = z.number().int().nonnegative();
