// Creates an admin, or resets the password of an existing one, in the local or remote D1.
//   pnpm --filter @netwatch/api admin:create -- --email you@example.com [--remote]
// The password is typed at a hidden prompt (or read from ADMIN_PASSWORD when stdin is not a
// terminal). Only its PBKDF2 hash leaves this process; the temporary SQL file is deleted.
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { hashPassword } from '../src/lib/crypto.ts';

const MIN_PASSWORD = 10;

const { values } = parseArgs({
  options: { email: { type: 'string' }, remote: { type: 'boolean', default: false } },
});
const email = values.email?.trim().toLowerCase();
if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
  console.error('Usage: admin:create -- --email you@example.com [--remote]');
  process.exit(1);
}

function readHidden(prompt: string): Promise<string> {
  return new Promise((resolve) => {
    process.stdout.write(prompt);
    const stdin = process.stdin;
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    let value = '';
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') {
          stdin.off('data', onData);
          stdin.setRawMode(false);
          stdin.pause();
          process.stdout.write('\n');
          resolve(value);
          return;
        }
        if (ch === '\u0003') process.exit(130); // Ctrl+C
        if (ch === '\u007f' || ch === '\b') value = value.slice(0, -1);
        else value += ch;
      }
    };
    stdin.on('data', onData);
  });
}

let password: string;
if (process.stdin.isTTY) {
  password = await readHidden('Password: ');
  if ((await readHidden('Repeat password: ')) !== password) {
    console.error('Passwords do not match.');
    process.exit(1);
  }
} else {
  password = process.env.ADMIN_PASSWORD ?? '';
}
if (password.length < MIN_PASSWORD) {
  console.error(`Password must be at least ${MIN_PASSWORD} characters.`);
  process.exit(1);
}

const q = (v: string) => `'${v.replace(/'/g, "''")}'`;
const sql =
  `INSERT INTO admins (id, email, password_hash, created_at) ` +
  `VALUES (${q(crypto.randomUUID())}, ${q(email)}, ${q(await hashPassword(password))}, ${Date.now()}) ` +
  `ON CONFLICT(email) DO UPDATE SET password_hash = excluded.password_hash;\n`;

const file = '.wrangler/create-admin.sql';
mkdirSync('.wrangler', { recursive: true });
writeFileSync(file, sql);
try {
  const target = values.remote ? '--remote' : '--local';
  // Fixed arguments only (no user input), so running through the shell is safe.
  const res = spawnSync(`pnpm exec wrangler d1 execute netwatch ${target} --file=${file} -y`, {
    stdio: 'inherit',
    shell: true,
  });
  if (res.status !== 0) process.exit(res.status ?? 1);
  console.log(`Admin ${email} is ready (${values.remote ? 'remote' : 'local'} D1).`);
} finally {
  rmSync(file, { force: true });
}
