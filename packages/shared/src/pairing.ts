import { z } from 'zod';
import type { RegisterResponse } from './agent';
import { uuidSchema } from './common';

/** How long a QR code can be used. */
export const PAIRING_TTL_MS = 10 * 60 * 1000;

// POST /api/agent/pair: a board that is not connected yet asks for its QR code, then repeats the
// call with the same secret until a user picked the site.
export const pairRequestSchema = z.object({
  /** 32 random bytes in hex, made by the board and never shown. */
  secret: z.string().regex(/^[0-9a-f]{64}$/),
  hostname: z.string().trim().min(1).max(255),
  version: z.string().trim().min(1).max(64),
  local_ip: z.ipv4().optional(),
});
export type PairRequest = z.infer<typeof pairRequestSchema>;
export type PairResponse =
  | { status: 'pending'; code: string; url: string; expires_at: number }
  | ({ status: 'linked' } & RegisterResponse);

/** The ID code as stored: people type it in any case, with or without the dash. */
export const normalizePairingCode = (text: string) => text.toUpperCase().replace(/[^A-Z0-9]/g, '');

/** GET /api/admin/pairings/:code — the board behind a scanned QR code. */
export interface PairingInfo {
  hostname: string;
  version: string;
  local_ip: string | null;
  expires_at: number;
}

// POST /api/admin/pairings/:code
export const claimPairingRequestSchema = z.object({ site_id: uuidSchema });
export type ClaimPairingRequest = z.infer<typeof claimPairingRequestSchema>;
