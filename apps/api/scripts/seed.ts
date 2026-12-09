// Writes .wrangler/seed.sql: a demo company with an owner, 1 site, 5 devices. Idempotent (fixed ids).
// Run via `pnpm db:seed:local`, then sign in on the dashboard with the dev login using
// SEED_EMAIL (default admin@netwatch.local). Set SEED_TELEGRAM_CHAT_ID for the site's alerts.
import { mkdirSync, writeFileSync } from 'node:fs';

const COMPANY_ID = '00000000-0000-4000-8000-000000000010';
const USER_ID = '00000000-0000-4000-8000-000000000001';
const SITE_ID = '00000000-0000-4000-8000-000000000100';
const INSTALL_KEY = 'DEMO-SITE-0000-0001';

const email = (process.env.SEED_EMAIL ?? 'admin@netwatch.local').toLowerCase();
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
  `DELETE FROM user_identities WHERE provider = 'dev' AND subject = ${q(email)};`,
  `DELETE FROM companies WHERE id = ${q(COMPANY_ID)};`,
  `DELETE FROM sites WHERE id = ${q(SITE_ID)} OR install_key = ${q(INSTALL_KEY)};`,
  `INSERT INTO companies (id, name, created_at) VALUES (${q(COMPANY_ID)}, 'Demo Company', ${now});`,
  `INSERT INTO users (id, company_id, role, name, email, created_at) VALUES (${q(USER_ID)}, ${q(COMPANY_ID)}, 'owner', 'Demo Admin', ${q(email)}, ${now});`,
  `INSERT INTO user_identities (provider, subject, user_id, email, created_at) VALUES ('dev', ${q(email)}, ${q(USER_ID)}, ${q(email)}, ${now});`,
  `INSERT INTO sites (id, company_id, name, install_key, telegram_chat_id, created_at) VALUES (${q(SITE_ID)}, ${q(COMPANY_ID)}, 'Demo Site', ${q(INSTALL_KEY)}, ${q(chatId)}, ${now});`,
  ...devices.map(
    ([id, name, ip, type]) =>
      `INSERT INTO devices (id, site_id, name, ip, type, created_at) VALUES (${q(id)}, ${q(SITE_ID)}, ${q(name)}, ${q(ip)}, ${q(type)}, ${now});`,
  ),
].join('\n');

mkdirSync('.wrangler', { recursive: true });
writeFileSync('.wrangler/seed.sql', sql + '\n');
console.log(`Seed SQL written. Dev login: ${email}  Install key: ${INSTALL_KEY}`);
