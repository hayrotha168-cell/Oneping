import type {
  AuthProviders,
  PairingInfo,
  Scan,
  TelegramGroupKind,
  TelegramLinkInfo,
  DefaultDevice,
  DefaultDevicesRequest,
  DeviceTypeInfo,
  CreateDeviceRequest,
  CreatedInvite,
  DevLoginRequest,
  CreateSiteRequest,
  Device,
  EventsResponse,
  EventType,
  Invite,
  InviteInfo,
  Me,
  Member,
  OverviewResponse,
  Role,
  Site,
  UpdateDeviceRequest,
  UpdateSiteRequest,
  AgentVersionsResponse,
  FirmwareManifest,
} from '@netwatch/shared';

/** Empty = same origin (Vite proxies /api in dev). Set VITE_API_URL for a separate API host. */
const BASE = (import.meta.env.VITE_API_URL ?? '').replace(/\/$/, '');

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly issues?: unknown,
  ) {
    super(message);
  }
}

interface Issue {
  path?: (string | number)[];
  message?: string;
}

function describe(data: { error?: string; issues?: Issue[] } | null, status: number): string {
  if (data?.issues?.length) {
    return data.issues
      .map((i) => (i.path?.length ? `${i.path.join('.')}: ${i.message}` : i.message))
      .join('; ');
  }
  return data?.error ?? `Request failed (HTTP ${status})`;
}

/** JSON in and out; a Blob body is sent as-is with its own type (logo uploads). */
async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  const raw = body instanceof Blob;
  try {
    res = await fetch(BASE + path, {
      method,
      credentials: 'include',
      headers:
        body === undefined ? undefined : { 'content-type': raw ? body.type : 'application/json' },
      body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, 'Cannot reach the OnePing API');
  }
  if (res.status === 204) return undefined as T;
  const data = (await res.json().catch(() => null)) as T & { error?: string; issues?: Issue[] };
  if (!res.ok) throw new ApiError(res.status, describe(data, res.status), data?.issues);
  return data;
}

export interface EventsQuery {
  site_id?: string;
  device_id?: string;
  event?: EventType;
  from?: number;
  to?: number;
  page?: number;
  page_size?: number;
}

export function toQueryString(q: Record<string, string | number | undefined>): string {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== '') params.set(k, String(v));
  const s = params.toString();
  return s ? `?${s}` : '';
}

const sitePath = (id: string) => `/api/admin/sites/${encodeURIComponent(id)}`;

export const api = {
  // Sign-in (Google and Telegram are browser redirects: see signInUrl / TelegramLogin)
  providers: () => request<AuthProviders>('GET', '/api/auth/providers'),
  devLogin: (body: DevLoginRequest) => request<{ ok: true }>('POST', '/api/auth/dev', body),
  logout: () => request<{ ok: true }>('POST', '/api/auth/logout'),
  inviteInfo: (token: string) =>
    request<InviteInfo>('GET', `/api/auth/invites/${encodeURIComponent(token)}`),
  useInvite: (token: string) =>
    request<{ ok: true }>('POST', `/api/auth/invites/${encodeURIComponent(token)}/use`),

  // Account & company
  me: () => request<Me>('GET', '/api/admin/me'),
  unlinkIdentity: (provider: string) =>
    request<void>('DELETE', `/api/admin/me/identities/${encodeURIComponent(provider)}`),
  renameCompany: (name: string) =>
    request<{ id: string; name: string }>('PATCH', '/api/admin/company', { name }),
  members: () => request<Member[]>('GET', '/api/admin/members'),
  deviceTypes: () => request<DeviceTypeInfo[]>('GET', '/api/admin/device-types'),
  addDeviceType: (name: string) =>
    request<DeviceTypeInfo[]>('POST', '/api/admin/device-types', { name }),
  renameDeviceType: (from: string, name: string) =>
    request<DeviceTypeInfo[]>('PATCH', `/api/admin/device-types/${encodeURIComponent(from)}`, {
      name,
    }),
  deleteDeviceType: (name: string) =>
    request<void>('DELETE', `/api/admin/device-types/${encodeURIComponent(name)}`),
  defaultDevices: () => request<DefaultDevice[]>('GET', '/api/admin/default-devices'),
  saveDefaultDevices: (devices: DefaultDevicesRequest['devices']) =>
    request<DefaultDevice[]>('PUT', '/api/admin/default-devices', { devices }),
  setRole: (id: string, role: Role) =>
    request<{ id: string; role: Role }>('PATCH', `/api/admin/members/${encodeURIComponent(id)}`, {
      role,
    }),
  removeMember: (id: string) =>
    request<void>('DELETE', `/api/admin/members/${encodeURIComponent(id)}`),
  invites: () => request<Invite[]>('GET', '/api/admin/invites'),
  createInvite: (role: Role) => request<CreatedInvite>('POST', '/api/admin/invites', { role }),
  deleteInvite: (id: string) =>
    request<void>('DELETE', `/api/admin/invites/${encodeURIComponent(id)}`),

  overview: () => request<OverviewResponse>('GET', '/api/admin/overview'),
  sites: () => request<Site[]>('GET', '/api/admin/sites'),
  pairing: (code: string) =>
    request<PairingInfo>('GET', `/api/admin/pairings/${encodeURIComponent(code)}`),
  claimPairing: (code: string, siteId: string) =>
    request<{ ok: true }>('POST', `/api/admin/pairings/${encodeURIComponent(code)}`, {
      site_id: siteId,
    }),
  site: (id: string) => request<Site>('GET', sitePath(id)),
  createSite: (body: CreateSiteRequest) => request<Site>('POST', '/api/admin/sites', body),
  updateSite: (id: string, body: UpdateSiteRequest) => request<Site>('PATCH', sitePath(id), body),
  deleteSite: (id: string) => request<void>('DELETE', sitePath(id)),
  uploadLogo: (id: string, logo: Blob) =>
    request<{ logo_updated_at: number }>('PUT', `${sitePath(id)}/logo`, logo),
  deleteLogo: (id: string) => request<void>('DELETE', `${sitePath(id)}/logo`),
  rotateKey: (id: string) => request<Site>('POST', `${sitePath(id)}/rotate-key`),
  disconnectAgent: (id: string) =>
    request<{ disconnected: number }>('POST', `${sitePath(id)}/agent/disconnect`),
  restartAgent: (id: string) => request<Site>('POST', `${sitePath(id)}/agent/restart`),
  telegramTest: (id: string) => request<{ ok: true }>('POST', `${sitePath(id)}/telegram-test`),
  telegramInfo: (id: string) => request<TelegramLinkInfo>('GET', `${sitePath(id)}/telegram`),
  telegramDisconnect: (id: string, kind: TelegramGroupKind) =>
    request<{ ok: true }>('POST', `${sitePath(id)}/telegram/disconnect`, { kind }),
  telegramTopicRemove: (id: string, type: string) =>
    request<void>('DELETE', `${sitePath(id)}/telegram/topics/${encodeURIComponent(type)}`),
  sendDailyReport: (id: string) =>
    request<{ ok: true }>('POST', `${sitePath(id)}/daily-report/send`),

  devices: (siteId: string) => request<Device[]>('GET', `${sitePath(siteId)}/devices`),
  createDevice: (siteId: string, body: CreateDeviceRequest) =>
    request<Device>('POST', `${sitePath(siteId)}/devices`, body),
  updateDevice: (siteId: string, deviceId: string, body: UpdateDeviceRequest) =>
    request<Device>('PATCH', `${sitePath(siteId)}/devices/${encodeURIComponent(deviceId)}`, body),
  deleteDevices: (siteId: string, deviceIds: string[]) =>
    request<{ deleted: number }>('POST', `${sitePath(siteId)}/devices/delete`, {
      device_ids: deviceIds,
    }),
  deleteDevice: (siteId: string, deviceId: string) =>
    request<void>('DELETE', `${sitePath(siteId)}/devices/${encodeURIComponent(deviceId)}`),

  agentVersions: () => request<AgentVersionsResponse>('GET', '/api/admin/agent-versions'),
  /** null when the site was never scanned (204). */
  latestScan: async (siteId: string) =>
    (await request<Scan | undefined>('GET', `${sitePath(siteId)}/scans/latest`)) ?? null,
  startScan: (siteId: string, range: string | null) =>
    request<Scan>('POST', `${sitePath(siteId)}/scans`, { range }),
  approveUpdate: (siteIds: string[], version: string, force = false) =>
    request<{ updated: number }>('POST', '/api/admin/agent-updates', {
      site_ids: siteIds,
      version,
      force,
    }),
  cancelUpdate: (siteId: string) =>
    request<void>('DELETE', `/api/admin/agent-updates/${encodeURIComponent(siteId)}`),

  events: (q: EventsQuery) =>
    request<EventsResponse>('GET', `/api/admin/events${toQueryString({ ...q })}`),
};

/** Image URL of a site's logo; `version` (logo_updated_at) makes it cacheable forever. */
/** PDF of the site's report for the last 24 hours (download link). */
export const dailyReportUrl = (siteId: string) => `${BASE}${sitePath(siteId)}/daily-report`;

export const siteLogoUrl = (siteId: string, version: number) =>
  `${BASE}${sitePath(siteId)}/logo?v=${version}`;

/** Full-page redirect that starts Google sign-in (or links Google when signed in). */
export const googleSignInUrl = `${BASE}/api/auth/google/start`;
/** Where the Telegram Login Widget sends the browser after the user confirms. */
export const telegramCallbackUrl = () =>
  `${BASE || window.location.origin}/api/auth/telegram/callback`;

/** Download URL for GET /api/admin/reports/export with the given filters. */
export function exportUrl(
  q: Omit<EventsQuery, 'page' | 'page_size'>,
  format: 'csv' | 'xlsx',
  sheet: 'events' | 'summary' = 'events',
): string {
  return `${BASE}/api/admin/reports/export${toQueryString({ ...q, format, sheet: format === 'csv' ? sheet : undefined })}`;
}

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Manifest written by `pnpm --filter @netwatch/agent release`; served as a static asset. */
export interface AgentRelease {
  version: string;
  api_url: string;
  built_at: number;
  files: { kind: 'exe' | 'msi' | 'compact' | 'zip'; name: string; size: number; sha256: string }[];
}

export const DOWNLOADS_PATH = '/downloads';

/** null when no installer has been published with this dashboard build. */
export const fetchAgentRelease = () => fetchManifest<AgentRelease>('agent.json');

/** The ESP32 firmware, staged by apps/agent-esp32/scripts/release.mjs. */
export const fetchFirmwareRelease = () => fetchManifest<FirmwareManifest>('firmware.json');

async function fetchManifest<T>(name: string): Promise<T | null> {
  const res = await fetch(`${DOWNLOADS_PATH}/${name}`, { cache: 'no-cache' }).catch(() => null);
  if (!res?.ok || !res.headers.get('content-type')?.includes('json')) return null;
  return (await res.json()) as T;
}
