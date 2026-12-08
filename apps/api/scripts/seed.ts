// Writes .wrangler/seed.sql: 1 admin, 1 demo site, 5 devices. Idempotent (fixed ids).
// Run via `pnpm db:seed:local`. Override defaults with SEED_ADMIN_EMAIL, SEED_ADMIN_PASSWORD,
// SEED_TELEGRAM_CHAT_ID.
import { mkdirSync, writeFileSync } from 'node:fs';
import { hashPassword } from '../src/lib/crypto.ts';

const ADMIN_ID = '00000000-0000-4000-8000-000000000001';
const SITE_ID = '00000000-0000-4000-8000-000000000100';
const INSTALL_KEY = 'DEMO-SITE-0000-0001';

const email = process.env.SEED_ADMIN_EMAIL ?? 'admin@netwatch.local';
const password = process.env.SEED_ADMIN_PASSWORD ?? 'netwatch-dev';
const chatId = process.env.SEED_TELEGRAM_CHAT_ID ?? null;

const devices: [string, string, string, string][] = [
  ['00000000-0000-4000-8000-000000000201', 'Loopback (always up)', '127.0.0.1', 'server'],
  ['00000000-0000-4000-8000-000000000202', 'Gateway', '192.168.1.1', 'router'],
  ['00000000-0000-4000-8000-000000000203', 'Core switch', '192.168.1.2', 'switch'],
  ['00000000-0000-4000-8000-000000000204', 'NVR', '192.168.1.10', 'nvr'],
  ['00000000-0000-4000-8000-000000000205', 'TEST-NET (always down)', '192.0.2.1', 'other'],
];

const q = (v: string | number | null): string =>
  v === null ? 'NULL' : typeof v === 'number' ? String(v) : `'${v.replace(/'/g, "''")}'`;

const now = Date.now();
const sql = [
  `DELETE FROM admins WHERE id = ${q(ADMIN_ID)} OR email = ${q(email)};`,
  `INSERT INTO admins (id, email, password_hash, created_at) VALUES (${q(ADMIN_ID)}, ${q(email)}, ${q(await hashPassword(password))}, ${now});`,
  `DELETE FROM sites WHERE id = ${q(SITE_ID)} OR install_key = ${q(INSTALL_KEY)};`,
  `INSERT INTO sites (id, name, install_key, telegram_chat_id, created_at) VALUES (${q(SITE_ID)}, 'Demo Site', ${q(INSTALL_KEY)}, ${q(chatId)}, ${now});`,
  ...devices.map(
    ([id, name, ip, type]) =>
      `INSERT INTO devices (id, site_id, name, ip, type, created_at) VALUES (${q(id)}, ${q(SITE_ID)}, ${q(name)}, ${q(ip)}, ${q(type)}, ${now});`,
  ),
].join('\n');

mkdirSync('.wrangler', { recursive: true });
writeFileSync('.wrangler/seed.sql', sql + '\n');
console.log(`Seed SQL written. Admin: ${email}  Install key: ${INSTALL_KEY}`);
