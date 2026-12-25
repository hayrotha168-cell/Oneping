/* global process, console, Buffer */
// Builds the ESP32 firmware and stages it for Force update on the dashboard's Versions page.
//   node apps/agent-esp32/scripts/release.mjs --notes "What changed"
//   --skip-build   only stage the last builds
// Output: apps/dashboard/public/downloads/{OnePing-ESP32-<board>.bin, …-new-board.bin, firmware.json}; they go
// live with the next deploy. The version is AGENT_VERSION in src/version.h.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, '..', 'dashboard', 'public', 'downloads');
const read = (file) => readFileSync(join(root, file), 'utf8');
const fail = (message) => {
  console.error(message);
  process.exit(1);
};

const version = /AGENT_VERSION "([^"]+)"/.exec(read('src/version.h'))?.[1];
const panel = /#define SCREEN_PANEL (\d)/.exec(read('src/board.h'))?.[1];
if (!version?.endsWith('-esp32') || !panel) fail('Cannot read the version or the panel.');
if (existsSync(join(root, 'src/dev_capture.h')))
  fail('src/dev_capture.h is for development only: delete it first.');

/** PlatformIO environment -> UPDATE_BOARD (src/board.h). */
const boards = {
  'esp32-p4': `esp32-p4-panel${panel}`,
  'esp32-p4-v1': `esp32-p4-v1-panel${panel}`,
  'wt32-eth01': 'wt32-eth01',
};
const pio = join(
  homedir(),
  '.platformio/penv',
  process.platform === 'win32' ? 'Scripts/pio.exe' : 'bin/pio',
);
const notesAt = process.argv.indexOf('--notes');
const notes = notesAt > 0 ? (process.argv[notesAt + 1] ?? '').trim() : '';

const images = Object.entries(boards).map(([env, board]) => {
  if (!process.argv.includes('--skip-build')) {
    console.log(`Building ${env} ${version}…`);
    const res = spawnSync(pio, ['run', '-e', env], {
      cwd: root,
      stdio: 'inherit',
      env: { ...process.env, PYTHONIOENCODING: 'utf8' },
    });
    if (res.status !== 0) fail(`${env} did not build.`);
  }
  // Read now: PlatformIO may clean the folder when it builds the next environment.
  const bytes = readFileSync(join(root, '.pio/build', env, 'firmware.bin'));
  for (const text of [version, `&board=${board}`])
    if (!bytes.includes(Buffer.from(`${text}\0`)))
      fail(`${env}: the image is not ${text}. Build it again.`);
  // With the bootloader, for a new board: written at 0x0 over USB.
  const factory = readFileSync(join(root, '.pio/build', env, 'firmware.factory.bin'));
  if (!factory.subarray(0x10000).equals(bytes))
    fail(`${env}: firmware.factory.bin does not hold this firmware.bin. Build it again.`);
  return { board, bytes, factory };
});

mkdirSync(outDir, { recursive: true });
const stage = (name, bytes) => {
  writeFileSync(join(outDir, name), bytes);
  return { name, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
};
const manifest = {
  version,
  built_at: Date.now(),
  notes,
  files: images.map(({ board, bytes, factory }) => ({
    board,
    ...stage(`OnePing-ESP32-${board}.bin`, bytes),
    factory: stage(`OnePing-ESP32-${board}-new-board.bin`, factory),
  })),
};
writeFileSync(join(outDir, 'firmware.json'), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`Staged ${version} for ${manifest.files.map((f) => f.board).join(', ')} in ${outDir}`);
