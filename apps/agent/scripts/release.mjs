/* global process, console */
// Builds the agent installers and stages them for the dashboard's download section.
//   pnpm --filter @netwatch/agent release            (API URL defaults to production)
//   pnpm --filter @netwatch/agent release -- --notes "What changed"   (shown in the update popup)
//   pnpm --filter @netwatch/agent release -- --skip-build   (only re-stage the last build)
// NETWATCH_API_URL overrides the API URL baked into the agent.
// Update packages are signed with the key in TAURI_SIGNING_PRIVATE_KEY, by default
// ~/.tauri/oneping-updater.key (back it up: agents only accept updates signed by it).
// Output: apps/dashboard/public/downloads/{OnePing-Agent-Setup.exe, OnePing-Agent.msi, agent.json}
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const PROD_API_URL = 'https://oneping.1dev.biz';
const agentDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const bundleDir = join(agentDir, 'src-tauri', 'target', 'release', 'bundle');
const outDir = join(agentDir, '..', 'dashboard', 'public', 'downloads');
const apiUrl = process.env.NETWATCH_API_URL || PROD_API_URL;
const { version } = JSON.parse(
  readFileSync(join(agentDir, 'src-tauri', 'tauri.conf.json'), 'utf8'),
);

// The agent reports CARGO_PKG_VERSION; the updater compares tauri.conf.json. Keep them equal.
const cargoVersion = /^version = "([^"]+)"/m.exec(
  readFileSync(join(agentDir, 'src-tauri', 'Cargo.toml'), 'utf8'),
)?.[1];
if (cargoVersion !== version) {
  console.error(`Cargo.toml version ${cargoVersion} differs from tauri.conf.json ${version}.`);
  process.exit(1);
}

const notesAt = process.argv.indexOf('--notes');
const notes = notesAt > 0 ? (process.argv[notesAt + 1] ?? '').trim() : '';

const signingEnv = {};
if (!process.env.TAURI_SIGNING_PRIVATE_KEY) {
  const keyFile = join(homedir(), '.tauri', 'oneping-updater.key');
  try {
    statSync(keyFile);
  } catch {
    console.error(`No updater signing key: set TAURI_SIGNING_PRIVATE_KEY or create ${keyFile}.`);
    process.exit(1);
  }
  signingEnv.TAURI_SIGNING_PRIVATE_KEY = keyFile;
  signingEnv.TAURI_SIGNING_PRIVATE_KEY_PASSWORD =
    process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ?? '';
}

if (!process.argv.includes('--skip-build')) {
  console.log(`Building OnePing Agent ${version} for ${apiUrl}…`);
  const res = spawnSync('pnpm tauri build', {
    cwd: agentDir,
    stdio: 'inherit',
    shell: true,
    env: { ...process.env, ...signingEnv, NETWATCH_API_URL: apiUrl },
  });
  if (res.status !== 0) process.exit(res.status ?? 1);
}

/** The bundle for this version; Tauri names it e.g. "OnePing Agent_0.1.0_x64-setup.exe". */
function find(sub, suffix) {
  const dir = join(bundleDir, sub);
  const name = readdirSync(dir).find((f) => f.includes(`_${version}_`) && f.endsWith(suffix));
  if (!name) throw new Error(`No ${suffix} for version ${version} in ${dir}`);
  return join(dir, name);
}

const files = [
  { src: find('nsis', '-setup.exe'), name: 'OnePing-Agent-Setup.exe', kind: 'exe' },
  { src: find('msi', '.msi'), name: 'OnePing-Agent.msi', kind: 'msi' },
];

mkdirSync(outDir, { recursive: true });
const manifest = {
  version,
  api_url: apiUrl,
  built_at: Date.now(),
  notes,
  files: files.map(({ src, name, kind }) => {
    copyFileSync(src, join(outDir, name));
    const bytes = readFileSync(src);
    // The updater installs the NSIS setup.exe; tauri build writes its signature next to it.
    const signature = kind === 'exe' ? readFileSync(`${src}.sig`, 'utf8').trim() : undefined;
    return {
      kind,
      name,
      size: statSync(src).size,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      ...(signature ? { signature } : {}),
    };
  }),
};
writeFileSync(join(outDir, 'agent.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log(`Staged ${files.length} installers in ${outDir}. Deploy the API to publish them.`);
