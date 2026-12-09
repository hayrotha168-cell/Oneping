import { z } from 'zod';

/** Network scans: the dashboard asks, the site's agent scans its LAN and reports what answered. */

/** Agents before this version ignore scan requests. */
export const SCAN_MIN_AGENT_VERSION = '0.1.5';
export const MAX_SCAN_ADDRESSES = 1024;
/** TCP ports the agent checks on each host that answers; they also hint at the device type. */
export const SCAN_PORTS = [
  21, 22, 23, 53, 80, 443, 445, 554, 3389, 8000, 8080, 8291, 8443, 9100, 37777,
] as const;
/** A pending scan the agent has not picked up by then is reported as failed. */
export const SCAN_PICKUP_MS = 3 * 60 * 1000;
/** A running scan that has not finished by then is reported as failed. */
export const SCAN_RUN_MS = 10 * 60 * 1000;

export const SCAN_RANGE_MESSAGE = 'Enter a range like 192.168.1.0/24 or 192.168.1.10-50';
export const SCAN_SIZE_MESSAGE = `At most ${MAX_SCAN_ADDRESSES.toLocaleString('en-US')} addresses per scan (/22 or smaller)`;
export const SCAN_PRIVATE_MESSAGE =
  'Only private addresses can be scanned (192.168.x.x, 10.x.x.x, 172.16–31.x.x)';

function ipv4ToInt(s: string): number | null {
  const parts = s.split('.');
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const v = Number(p);
    if (v > 255) return null;
    n = n * 256 + v;
  }
  return n;
}

export const intToIpv4 = (n: number) =>
  [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');

/** 10/8, 172.16/12, 192.168/16. */
export function isPrivateIpv4(n: number): boolean {
  return n >>> 24 === 10 || n >>> 20 === ((172 << 4) | 1) || n >>> 16 === ((192 << 8) | 168);
}

export type ScanRangeResult =
  { ok: true; first: number; last: number; count: number } | { ok: false; error: string };

/**
 * Reads "192.168.1.0/24", "192.168.1.10-192.168.1.50" or "192.168.1.10-50". A CIDR block
 * leaves out its network and broadcast addresses (except /31 and /32).
 */
export function parseScanRange(input: string): ScanRangeResult {
  const s = input.trim();
  let first: number | null;
  let last: number | null;
  const cidr = /^([\d.]+)\/(\d{1,2})$/.exec(s);
  const dash = /^([\d.]+)\s*-\s*([\d.]+)$/.exec(s);
  if (cidr) {
    const ip = ipv4ToInt(cidr[1] ?? '');
    const prefix = Number(cidr[2]);
    if (ip === null || prefix > 32) return { ok: false, error: SCAN_RANGE_MESSAGE };
    const size = 2 ** (32 - prefix);
    const net = Math.floor(ip / size) * size;
    first = size > 2 ? net + 1 : net;
    last = size > 2 ? net + size - 2 : net + size - 1;
  } else if (dash) {
    first = ipv4ToInt(dash[1] ?? '');
    const end = dash[2] ?? '';
    if (first !== null && /^\d{1,3}$/.test(end)) {
      const v = Number(end);
      last = v > 255 ? null : Math.floor(first / 256) * 256 + v;
    } else {
      last = ipv4ToInt(end);
    }
  } else {
    const one = ipv4ToInt(s);
    first = one;
    last = one;
  }
  if (first === null || last === null || last < first)
    return { ok: false, error: SCAN_RANGE_MESSAGE };
  const count = last - first + 1;
  if (count > MAX_SCAN_ADDRESSES) return { ok: false, error: SCAN_SIZE_MESSAGE };
  if (!isPrivateIpv4(first) || !isPrivateIpv4(last))
    return { ok: false, error: SCAN_PRIVATE_MESSAGE };
  return { ok: true, first, last, count };
}

export const scanRangeSchema = z
  .string()
  .trim()
  .max(40)
  .superRefine((v, ctx) => {
    const r = parseScanRange(v);
    if (!r.ok) ctx.addIssue({ code: 'custom', message: r.error });
  });

// ---------- Dashboard ----------

// POST /api/admin/sites/:id/scans — no range = the agent PC's own network
export const startScanRequestSchema = z.object({ range: scanRangeSchema.nullable().optional() });
export type StartScanRequest = z.infer<typeof startScanRequestSchema>;

export type ScanStatus = 'pending' | 'running' | 'done' | 'failed';

export interface ScanHostResult extends ScanHost {
  /** Best guess from the ports, the gateway and the name, e.g. "Camera" or "Router". */
  type_guess: string;
  /** The site's device with this IP, when it is already monitored. */
  device_id: string | null;
}

/** GET /api/admin/sites/:id/scans/latest (204 when the site was never scanned) */
export interface Scan {
  id: string;
  status: ScanStatus;
  /** What was asked for; null = the agent PC's own network. */
  range: string | null;
  /** What the agent actually scanned, e.g. "192.168.1.0/24". */
  network: string | null;
  requested_at: number;
  started_at: number | null;
  finished_at: number | null;
  error: string | null;
  hosts: ScanHostResult[];
}

// ---------- Agent ----------

/** In the heartbeat response: a scan for the agent to run now. */
export interface AgentScanRequest {
  id: string;
  range: string | null;
}

export const scanHostSchema = z.object({
  ip: z.ipv4(),
  /** Host name from reverse DNS / NetBIOS, when Windows finds one. */
  name: z.string().trim().max(255).nullable(),
  /** "aa:bb:cc:dd:ee:ff" from the PC's ARP table; null when unknown. */
  mac: z
    .string()
    .regex(/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/)
    .nullable(),
  /** Ping time; null when the host only answered ARP or a port (ping blocked). */
  latency_ms: z.number().int().nonnegative().nullable(),
  ports: z.array(z.number().int().min(1).max(65535)).max(64),
  is_gateway: z.boolean(),
});
export type ScanHost = z.infer<typeof scanHostSchema>;

// POST /api/agent/scans/:id
export const agentScanReportSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('running'), network: z.string().trim().min(1).max(40) }),
  z.object({
    status: z.literal('done'),
    network: z.string().trim().min(1).max(40),
    hosts: z.array(scanHostSchema).max(MAX_SCAN_ADDRESSES),
  }),
  z.object({ status: z.literal('failed'), error: z.string().trim().min(1).max(500) }),
]);
export type AgentScanReport = z.infer<typeof agentScanReportSchema>;

/** Guesses a device type from what the scan found. The dashboard lets the user change it. */
export function guessDeviceType(h: Pick<ScanHost, 'ports' | 'is_gateway' | 'name'>): string {
  const p = new Set(h.ports);
  const name = (h.name ?? '').toLowerCase();
  if (h.is_gateway || p.has(8291)) return 'Router';
  if (/\b[nd]vr\b|nvr|dvr/.test(name)) return 'NVR';
  if (p.has(37777) || p.has(554) || p.has(8000)) return 'Camera';
  if (p.has(9100)) return 'Printer';
  if (p.has(3389) || p.has(445)) return 'Computer';
  if (p.has(53)) return 'Router';
  return 'Other';
}
