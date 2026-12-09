import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { LOGO_MAX_BYTES, LOGO_TYPES } from '@netwatch/shared';
import type { LogoType } from '@netwatch/shared';
import { notFound } from '../lib/http';
import type { AppEnv } from '../types';

/** Site logos (mounted under /api/admin, so userAuth already ran). */
export const logoRoutes = new Hono<AppEnv>();

/** Checks the file's magic bytes, so the stored type always matches the content. */
export function sniffImage(b: Uint8Array): LogoType | null {
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  const ascii = (from: number, to: number) => String.fromCharCode(...b.subarray(from, to));
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp';
  return null;
}

async function ownSite(c: { env: Env; get: (k: 'user') => { company_id: string } }, id: string) {
  const site = await c.env.DB.prepare('SELECT id FROM sites WHERE id = ? AND company_id = ?')
    .bind(id, c.get('user').company_id)
    .first<{ id: string }>();
  return site ?? notFound('Site');
}

logoRoutes.put('/sites/:id/logo', async (c) => {
  const site = await ownSite(c, c.req.param('id'));
  const declared = (c.req.header('content-type') ?? '').split(';')[0]?.trim();
  if (!LOGO_TYPES.includes(declared as LogoType)) {
    throw new HTTPException(415, { message: 'Logo must be a PNG, JPEG or WebP image' });
  }
  const bytes = new Uint8Array(await c.req.arrayBuffer());
  if (bytes.length === 0) throw new HTTPException(400, { message: 'Empty file' });
  if (bytes.length > LOGO_MAX_BYTES) {
    throw new HTTPException(413, { message: `Logo must be at most ${LOGO_MAX_BYTES / 1024} KB` });
  }
  const type = sniffImage(bytes);
  if (!type) throw new HTTPException(415, { message: 'Logo must be a PNG, JPEG or WebP image' });

  const now = Date.now();
  const db = c.env.DB;
  await db.batch([
    db
      .prepare(
        `INSERT INTO site_logos (site_id, content_type, data, updated_at) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT (site_id) DO UPDATE SET content_type = ?2, data = ?3, updated_at = ?4`,
      )
      .bind(site.id, type, bytes, now),
    db.prepare('UPDATE sites SET logo_updated_at = ? WHERE id = ?').bind(now, site.id),
  ]);
  return c.json({ logo_updated_at: now });
});

logoRoutes.get('/sites/:id/logo', async (c) => {
  const site = await ownSite(c, c.req.param('id'));
  const logo = await c.env.DB.prepare(
    'SELECT content_type, data, updated_at FROM site_logos WHERE site_id = ?',
  )
    .bind(site.id)
    .first<{ content_type: string; data: ArrayBuffer | number[]; updated_at: number }>();
  if (!logo) notFound('Logo');
  const body = logo.data instanceof ArrayBuffer ? logo.data : new Uint8Array(logo.data);
  return c.body(body, 200, {
    'content-type': logo.content_type,
    // The dashboard adds ?v=<logo_updated_at>, so a cached copy never goes stale.
    'cache-control': 'private, max-age=31536000, immutable',
    'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'",
  });
});

logoRoutes.delete('/sites/:id/logo', async (c) => {
  const site = await ownSite(c, c.req.param('id'));
  const db = c.env.DB;
  await db.batch([
    db.prepare('DELETE FROM site_logos WHERE site_id = ?').bind(site.id),
    db.prepare('UPDATE sites SET logo_updated_at = NULL WHERE id = ?').bind(site.id),
  ]);
  return c.body(null, 204);
});
