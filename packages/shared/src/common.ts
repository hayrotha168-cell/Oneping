import { z } from 'zod';

/** Device types are a per-company list (Company page); devices store the type's name. */
export type DeviceType = string;
/** The list a new company starts with. */
export const DEFAULT_DEVICE_TYPES = [
  'Router',
  'Switch',
  'Access point',
  'NVR',
  'Camera',
  'Server',
  'Domain name',
  'Other',
] as const;

/** Device address meaning "the agent PC's default gateway" (agent 0.1.4+). */
export const GATEWAY_ADDRESS = 'gateway';

/** The devices a new company's sites start with (editable on the Company page). */
export const DEFAULT_SITE_DEVICES = [
  { name: 'Gateway', ip: GATEWAY_ADDRESS, type: 'Router' },
  { name: 'Google', ip: '8.8.8.8', type: 'Server' },
  { name: 'Cloudflare', ip: '1.1.1.1', type: 'Server' },
  { name: 'TC', ip: 'www.tc.com.kh', type: 'Domain name' },
  { name: 'Facebook', ip: 'www.facebook.com', type: 'Domain name' },
] as const;

/**
 * The 401 `error` an agent gets once it was disconnected (revoked, or its site deleted).
 * Agents 0.1.10+ then reset at once; any other 401 waits 5 minutes first.
 */
export const AGENT_DISCONNECTED_ERROR = 'Agent disconnected';

export const EVENT_TYPES = ['DOWN', 'UP', 'UNSTABLE', 'SITE_OFFLINE', 'SITE_ONLINE'] as const;
export type EventType = (typeof EVENT_TYPES)[number];

export const DEVICE_STATUSES = ['up', 'down', 'unstable', 'unknown'] as const;
export type DeviceStatus = (typeof DEVICE_STATUSES)[number];

export const SITE_STATUSES = ['online', 'offline', 'unknown'] as const;
export type SiteStatus = (typeof SITE_STATUSES)[number];

export const DISPLAY_TIME_ZONE = 'Asia/Phnom_Penh';

/** First agent version that reports UNSTABLE (older agents only send DOWN/UP). */
export const UNSTABLE_MIN_AGENT_VERSION = '0.1.11';

/** Max events accepted in one POST /api/agent/events batch. */
export const MAX_EVENT_BATCH = 500;

/** A site with no heartbeat for this long is reported offline. */
export const SITE_OFFLINE_AFTER_MS = 3 * 60 * 1000;
/** An agent installing an update gets this long before its site is reported offline. */
export const AGENT_UPDATE_GRACE_MS = 10 * 60 * 1000;

export const uuidSchema = z.uuid();
export const ipSchema = z.union([z.ipv4(), z.ipv6()]);

/** A DNS host name such as google.com or nvr01 (RFC 1123 labels, no scheme, port or path). */
const HOSTNAME_RE =
  /^(?=.{1,253}\.?$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.?$/;

export const HOST_MESSAGE = 'Enter an IP address or a domain name such as google.com';

/** The last label of a host name is never all digits, so "999.1.1.1" is a bad IP, not a name. */
const hostnameSchema = z
  .string()
  .regex(HOSTNAME_RE)
  .refine((s) => !/^\d+$/.test(s.replace(/\.$/, '').split('.').pop() ?? ''));

/** What a device is pinged at: an IPv4/IPv6 address or a host name (lower-cased). */
export const deviceAddressSchema = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.union([z.ipv4(), z.ipv6(), hostnameSchema], { error: HOST_MESSAGE }));

/** True for a literal IPv4/IPv6 address (no DNS lookup needed). */
export const isIpAddress = (s: string) => ipSchema.safeParse(s.trim()).success;

/** First agent version that resolves host names; older agents report such devices as DOWN. */
export const HOSTNAME_MIN_AGENT_VERSION = '0.1.4';
export const deviceTypeSchema = z.string().trim().min(1).max(40);
export const eventTypeSchema = z.enum(EVENT_TYPES);
/** Unix epoch milliseconds (UTC). */
export const unixMsSchema = z.number().int().nonnegative();
