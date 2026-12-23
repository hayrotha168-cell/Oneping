import { PAIRING_TTL_MS } from '@netwatch/shared';

const KEY = 'oneping.pairing';

/** Keeps a scanned /pair/… address across a sign-in that leaves the site (same tab only). */
export function rememberPairing(path: string) {
  if (!path.startsWith('/pair/')) return;
  sessionStorage.setItem(KEY, JSON.stringify({ path, at: Date.now() }));
}

/** The remembered address, once; null when there is none or its code has expired. */
export function takePairing(): string | null {
  const raw = sessionStorage.getItem(KEY);
  if (!raw) return null;
  sessionStorage.removeItem(KEY);
  try {
    const { path, at } = JSON.parse(raw) as { path: string; at: number };
    return path.startsWith('/pair/') && Date.now() - at < PAIRING_TTL_MS ? path : null;
  } catch {
    return null;
  }
}
