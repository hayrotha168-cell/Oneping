/* global process, console */
// Builds the agent installers and stages them for the dashboard's download section.
//   pnpm --filter @netwatch/agent release            (API URL defaults to production)
//   pnpm --filter @netwatch/agent release -- --skip-build   (only re-stage the last build)
// NETWATCH_API_URL overrides the API URL baked into the agent.
// Output: apps/dashboard/public/downloads/{NetWatch-Agent-Setup.exe, NetWatch-Agent.msi, agent.json}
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

if (!process.argv.includes('--skip-build')) {
  console.log(`Building NetWatch Agent ${version} for ${apiUrl}…`);
  const res = spawnSync('pnpm tauri build', {
    cwd: agentDir,
    stdio: 'inherit',
    shell: true,
    env: { ...process.env, NETWATCH_API_URL: apiUrl },
  });
  if (res.status !== 0) process.exit(res.status ?? 1);
}

/** The bundle for this version; Tauri names it e.g. "NetWatch Agent_0.1.0_x64-setup.exe". */
function find(sub, suffix) {
  const dir = join(bundleDir, sub);
  const name = readdirSync(dir).find((f) => f.includes(`_${version}_`) && f.endsWith(suffix));
  if (!name) throw new Error(`No ${suffix} for version ${version} in ${dir}`);
  return join(dir, name);
}

const files = [
  { src: find('nsis', '-setup.exe'), name: 'NetWatch-Agent-Setup.exe', kind: 'exe' },
  { src: find('msi', '.msi'), name: 'NetWatch-Agent.msi', kind: 'msi' },
];

mkdirSync(outDir, { recursive: true });
const manifest = {
  version,
  api_url: apiUrl,
  built_at: Date.now(),
  files: files.map(({ src, name, kind }) => {
    copyFileSync(src, join(outDir, name));
    const bytes = readFileSync(src);
    return {
      kind,
      name,
      size: statSync(src).size,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    };
  }),
};
writeFileSync(join(outDir, 'agent.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log(`Staged ${files.length} installers in ${outDir}. Deploy the API to publish them.`);
