import { env } from 'cloudflare:test';
import { strFromU8, unzipSync } from 'fflate';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EventsResponse } from '@netwatch/shared';
import { downtimeWithin } from '../src/lib/reports';
import { call, mockTelegram, setupSite } from './helpers';
import type { Fixture } from './helpers';

afterEach(() => vi.restoreAllMocks());

const T0 = Date.UTC(2026, 0, 15, 3, 0); // 2026-01-15 10:00 Phnom Penh
const MIN = 60_000;

/** Router: DOWN T0, UP T0+10m (600 s). Camera: DOWN T0+20m, still down. */
async function seedHistory(f: Fixture) {
  mockTelegram();
  // Devices existed well before the report range.
  await env.DB.prepare('UPDATE devices SET created_at = ? WHERE site_id = ?')
    .bind(T0 - 30 * 24 * 60 * MIN, f.siteId)
    .run();
  const [router, camera] = f.deviceIds as [string, string];
  const events = [
    { id: crypto.randomUUID(), device_id: router, event: 'DOWN', occurred_at: T0 },
    {
      id: crypto.randomUUID(),
      device_id: router,
      event: 'UP',
      latency_ms: 3,
      downtime_sec: 600,
      occurred_at: T0 + 10 * MIN,
    },
    { id: crypto.randomUUID(), device_id: camera, event: 'DOWN', occurred_at: T0 + 20 * MIN },
  ];
  const res = await call('/api/agent/events', { token: f.token, body: { events } });
  expect(res.status).toBe(200);
}

/** Response.text() drops the UTF-8 BOM, so this takes the already-decoded text. */
function parseCsv(text: string): string[][] {
  return text
    .replace(new RegExp(`^${String.fromCharCode(0xfeff)}`), '')
    .trimEnd()
    .split('\r\n')
    .map((l) => l.split(','));
}

describe('downtimeWithin', () => {
  const tr = (event: 'DOWN' | 'UP', at: number, downtime_sec: number | null = null) => ({
    device_id: 'd',
    event,
    occurred_at: at,
    downtime_sec,
  });
  it('sums DOWN→UP pairs clipped to the range', () => {
    expect(downtimeWithin([tr('DOWN', 100_000), tr('UP', 160_000)], undefined, 0, 1_000_000)).toBe(
      60,
    );
    expect(
      downtimeWithin([tr('DOWN', 100_000), tr('UP', 160_000)], undefined, 130_000, 1_000_000),
    ).toBe(30);
  });
  it('counts a device that was already down at range start', () => {
    expect(downtimeWithin([tr('UP', 50_000)], tr('DOWN', 0), 20_000, 100_000)).toBe(30);
  });
  it('counts an ongoing outage until the range end', () => {
    expect(downtimeWithin([tr('DOWN', 40_000)], undefined, 0, 100_000)).toBe(60);
  });
  it('uses downtime_sec for an UP whose DOWN is missing', () => {
    expect(downtimeWithin([tr('UP', 100_000, 30)], undefined, 0, 200_000)).toBe(30);
  });
  it('ignores repeated DOWNs', () => {
    expect(
      downtimeWithin([tr('DOWN', 0), tr('DOWN', 10_000), tr('UP', 20_000)], undefined, 0, 50_000),
    ).toBe(20);
  });
});

describe('GET /api/admin/reports/export', () => {
  it('requires login', async () => {
    expect((await call('/api/admin/reports/export')).status).toBe(401);
  });

  it('CSV rows match the events table for the same filters', async () => {
    const f = await setupSite();
    await seedHistory(f);
    const filters = `site_id=${f.siteId}&from=${T0 - 60 * MIN}&to=${T0 + 60 * MIN}`;

    const table = (await (
      await call(`/api/admin/events?${filters}&page_size=500`, { cookie: f.cookie })
    ).json()) as EventsResponse;
    const res = await call(`/api/admin/reports/export?${filters}&format=csv`, { cookie: f.cookie });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/csv');
    expect(res.headers.get('content-disposition')).toBe(
      'attachment; filename="netwatch-test-site-events-2026-01-15_2026-01-15.csv"',
    );
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]); // UTF-8 BOM for Excel
    const rows = parseCsv(new TextDecoder().decode(bytes));
    expect(rows[0]).toEqual(['Site', 'Device', 'IP', 'Type', 'Event', 'Time', 'Downtime']);
    expect(rows.length - 1).toBe(table.total);
    expect(rows.slice(1).map((r) => r[4])).toEqual(table.items.map((e) => e.event));
    expect(rows[1]).toEqual([
      'Test Site',
      'Camera',
      '10.0.0.20',
      'camera',
      'DOWN',
      '2026-01-15 10:20',
      '',
    ]);
    expect(rows[2]).toEqual([
      'Test Site',
      'Router',
      '10.0.0.1',
      'router',
      'UP',
      '2026-01-15 10:10',
      '10m',
    ]);

    // event filter narrows the Events sheet the same way
    const downOnly = parseCsv(
      await (
        await call(`/api/admin/reports/export?${filters}&event=DOWN`, { cookie: f.cookie })
      ).text(),
    );
    const downTable = (await (
      await call(`/api/admin/events?${filters}&event=DOWN`, { cookie: f.cookie })
    ).json()) as EventsResponse;
    expect(downOnly.length - 1).toBe(downTable.total);
  });

  it('summary gives down count, downtime and uptime % for the range', async () => {
    const f = await setupSite();
    await seedHistory(f);
    // 2-hour window: router down 10 min, camera down from T0+20m to the end (100 min).
    const filters = `site_id=${f.siteId}&from=${T0 - 60 * MIN}&to=${T0 + 60 * MIN}`;
    const rows = parseCsv(
      await (
        await call(`/api/admin/reports/export?${filters}&format=csv&sheet=summary`, {
          cookie: f.cookie,
        })
      ).text(),
    );
    expect(rows[0]).toEqual([
      'Site',
      'Device',
      'IP',
      'Type',
      'Down count',
      'Total downtime',
      'Downtime (s)',
      'Uptime %',
      'From',
      'To',
    ]);
    const byName = Object.fromEntries(rows.slice(1).map((r) => [r[1], r]));
    expect(byName.Router?.slice(4, 8)).toEqual(['1', '10m', '600', '91.67']);
    expect(byName.Camera?.slice(4, 8)).toEqual(['1', '40m', '2400', '66.67']);
    expect(byName.Router?.slice(8)).toEqual(['2026-01-15 09:00', '2026-01-15 11:00']);

    // A later window: router is up all along, camera was already down before it began.
    const later = parseCsv(
      await (
        await call(
          `/api/admin/reports/export?site_id=${f.siteId}&from=${T0 + 120 * MIN}&to=${T0 + 180 * MIN}&sheet=summary`,
          { cookie: f.cookie },
        )
      ).text(),
    );
    const laterBy = Object.fromEntries(later.slice(1).map((r) => [r[1], r]));
    expect(laterBy.Router?.slice(4, 8)).toEqual(['0', '0s', '0', '100']);
    expect(laterBy.Camera?.slice(4, 8)).toEqual(['0', '1h', '3600', '0']);
  });

  it('builds an XLSX with Events and Summary sheets', async () => {
    const f = await setupSite();
    await seedHistory(f);
    const res = await call(
      `/api/admin/reports/export?site_id=${f.siteId}&from=${T0 - 60 * MIN}&to=${T0 + 60 * MIN}&format=xlsx`,
      { cookie: f.cookie },
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe(
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    const files = unzipSync(new Uint8Array(await res.arrayBuffer()));
    expect(Object.keys(files).sort()).toEqual([
      '[Content_Types].xml',
      '_rels/.rels',
      'xl/_rels/workbook.xml.rels',
      'xl/styles.xml',
      'xl/workbook.xml',
      'xl/worksheets/sheet1.xml',
      'xl/worksheets/sheet2.xml',
    ]);
    const workbook = strFromU8(files['xl/workbook.xml'] as Uint8Array);
    expect(workbook).toContain('<sheet name="Events" sheetId="1" r:id="rId1"/>');
    expect(workbook).toContain('<sheet name="Summary" sheetId="2" r:id="rId2"/>');
    const events = strFromU8(files['xl/worksheets/sheet1.xml'] as Uint8Array);
    expect(events.match(/<row /g)).toHaveLength(4); // header + 3 events
    // Time cell is an Excel date serial for 10:20 Phnom Penh time
    const serial = (T0 + 20 * MIN + 7 * 3600_000) / 86_400_000 + 25_569;
    expect(events).toContain(`<c r="F2" s="2"><v>${serial}</v></c>`);
    const summary = strFromU8(files['xl/worksheets/sheet2.xml'] as Uint8Array);
    expect(summary).toContain('<v>91.67</v>');
  });

  it('neutralises spreadsheet formulas in CSV cells', async () => {
    const f = await setupSite();
    mockTelegram();
    await call(`/api/admin/sites/${f.siteId}/devices/${f.deviceIds[0]}`, {
      method: 'PATCH',
      cookie: f.cookie,
      body: { name: '=HYPERLINK("x")' },
    });
    await call('/api/agent/events', {
      token: f.token,
      body: {
        events: [
          { id: crypto.randomUUID(), device_id: f.deviceIds[0], event: 'DOWN', occurred_at: T0 },
        ],
      },
    });
    const text = await (
      await call(`/api/admin/reports/export?site_id=${f.siteId}`, { cookie: f.cookie })
    ).text();
    expect(text).toContain(`"'=HYPERLINK(""x"")"`);
  });

  it('rejects bad parameters', async () => {
    const f = await setupSite();
    expect((await call('/api/admin/reports/export?format=pdf', { cookie: f.cookie })).status).toBe(
      400,
    );
  });
});
