import { describe, expect, it } from 'vitest';
import { createExecutionContext, env, waitOnExecutionContext } from 'cloudflare:test';
import { LOGO_MAX_BYTES } from '@netwatch/shared';
import type { OverviewResponse, Site } from '@netwatch/shared';
import worker from '../src/index';
import { call, json, login } from './helpers';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

async function put(siteId: string, cookie: string, body: Uint8Array, type = 'image/png') {
  const ctx = createExecutionContext();
  const res = await worker.fetch(
    new Request(`https://api.test/api/admin/sites/${siteId}/logo`, {
      method: 'PUT',
      headers: { cookie, 'content-type': type },
      body,
    }),
    env,
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return res;
}

describe('site logos', () => {
  it('uploads, serves, versions and deletes a logo', async () => {
    const cookie = await login();
    const site = await json<Site>(await call('/api/admin/sites', { cookie, body: { name: 'A' } }));
    expect(site.logo_updated_at).toBeNull();
    expect((await call(`/api/admin/sites/${site.id}/logo`, { cookie })).status).toBe(404);

    const up = await put(site.id, cookie, PNG);
    expect(up.status).toBe(200);
    const { logo_updated_at } = await json<{ logo_updated_at: number }>(up);

    const got = await call(`/api/admin/sites/${site.id}/logo`, { cookie });
    expect(got.headers.get('content-type')).toBe('image/png');
    expect(got.headers.get('x-content-type-options')).toBe('nosniff');
    expect(new Uint8Array(await got.arrayBuffer())).toEqual(PNG);

    const after = await json<Site>(await call(`/api/admin/sites/${site.id}`, { cookie }));
    expect(after.logo_updated_at).toBe(logo_updated_at);
    const overview = await json<OverviewResponse>(await call('/api/admin/overview', { cookie }));
    expect(overview.sites[0]?.logo_updated_at).toBe(logo_updated_at);

    const del = await call(`/api/admin/sites/${site.id}/logo`, { method: 'DELETE', cookie });
    expect(del.status).toBe(204);
    expect((await call(`/api/admin/sites/${site.id}/logo`, { cookie })).status).toBe(404);
    const cleared = await json<Site>(await call(`/api/admin/sites/${site.id}`, { cookie }));
    expect(cleared.logo_updated_at).toBeNull();
  });

  it('rejects other formats, disguised files and large files', async () => {
    const cookie = await login();
    const site = await json<Site>(await call('/api/admin/sites', { cookie, body: { name: 'B' } }));
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>');
    expect((await put(site.id, cookie, svg, 'image/svg+xml')).status).toBe(415);
    expect((await put(site.id, cookie, svg, 'image/png')).status).toBe(415);
    const big = new Uint8Array(LOGO_MAX_BYTES + 1);
    big.set(PNG);
    expect((await put(site.id, cookie, big)).status).toBe(413);
  });

  it("hides another company's site logo", async () => {
    const cookie = await login();
    const site = await json<Site>(await call('/api/admin/sites', { cookie, body: { name: 'C' } }));
    await put(site.id, cookie, PNG);
    const other = await login('other@test.local', 'Other');
    expect((await call(`/api/admin/sites/${site.id}/logo`, { cookie: other })).status).toBe(404);
    expect((await put(site.id, other, PNG)).status).toBe(404);
  });
});
