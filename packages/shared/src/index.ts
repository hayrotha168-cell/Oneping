// API contract shared by the Worker, dashboard and agent UI.
// Zod schemas for every endpoint are added in Phase 1.

export const DEVICE_TYPES = ['router', 'switch', 'ap', 'nvr', 'camera', 'server', 'other'] as const;
export type DeviceType = (typeof DEVICE_TYPES)[number];

export const EVENT_TYPES = ['DOWN', 'UP', 'SITE_OFFLINE', 'SITE_ONLINE'] as const;
export type EventType = (typeof EVENT_TYPES)[number];

export const DISPLAY_TIME_ZONE = 'Asia/Phnom_Penh';
