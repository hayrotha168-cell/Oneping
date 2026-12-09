import { DEFAULT_DEVICE_TYPES, DEFAULT_SITE_DEVICES } from '@netwatch/shared';

/** Device types and default devices a new company starts with (same as migration 0007). */
export function companySeed(db: D1Database, companyId: string, now: number): D1PreparedStatement[] {
  return [
    ...DEFAULT_DEVICE_TYPES.map((name, i) =>
      db
        .prepare(
          'INSERT INTO device_types (company_id, name, position, created_at) VALUES (?, ?, ?, ?)',
        )
        .bind(companyId, name, i + 1, now),
    ),
    ...DEFAULT_SITE_DEVICES.map((d, i) =>
      db
        .prepare(
          'INSERT INTO default_devices (id, company_id, name, ip, type, position) VALUES (?, ?, ?, ?, ?, ?)',
        )
        .bind(crypto.randomUUID(), companyId, d.name, d.ip, d.type, i + 1),
    ),
  ];
}

/** The company's spelling of a device type, or null when it has no such type (case-insensitive). */
export async function canonicalType(
  db: D1Database,
  companyId: string,
  name: string,
): Promise<string | null> {
  const row = await db
    .prepare('SELECT name FROM device_types WHERE company_id = ? AND name = ?')
    .bind(companyId, name.trim())
    .first<{ name: string }>();
  return row?.name ?? null;
}
