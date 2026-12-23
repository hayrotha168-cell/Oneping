// Web Crypto helpers. Work in both the Workers runtime and Node 20+ (used by the seed script).

const encoder = new TextEncoder();

export function bytesToBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function randomBytes(n: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(n));
}

export async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(input));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Constant-time comparison of two strings of equal length. */
export function timingSafeEqualStr(a: string, b: string): boolean {
  const ab = encoder.encode(a);
  const bb = encoder.encode(b);
  if (ab.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ab.length; i++) diff |= (ab[i] ?? 0) ^ (bb[i] ?? 0);
  return diff === 0;
}

// Unambiguous alphabet (no 0/O, 1/I). 32 symbols, so `byte & 31` is unbiased.
const KEY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** Install key like `K7QX-3MPA-9TZC-WD4F` (80 bits). */
export function generateInstallKey(): string {
  const bytes = randomBytes(16);
  const chars = [...bytes].map((b) => KEY_ALPHABET[b & 31]);
  return [0, 4, 8, 12].map((i) => chars.slice(i, i + 4).join('')).join('-');
}

/** ID code on a board's screen, `K7QX3MPA` (40 bits: it lives 10 minutes and needs a login to use). */
export function generatePairingCode(): string {
  return [...randomBytes(8)].map((b) => KEY_ALPHABET[b & 31]).join('');
}

export function normalizeInstallKey(key: string): string {
  return key.trim().toUpperCase();
}

/** Agent token: `<agent_id>.<random>`; the id lets the server find the row, the hash proves it. */
export function generateAgentToken(agentId: string): string {
  return `${agentId}.${bytesToBase64Url(randomBytes(32))}`;
}
