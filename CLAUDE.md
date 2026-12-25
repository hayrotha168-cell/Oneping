# OnePing

Product name **OnePing** (shown in the dashboard, agent, alerts and installers). The codebase keeps the
codename `netwatch` for package names, the Worker, D1, env vars and the agent identifier `com.netwatch.agent`
(changing that would move the agent's local data); do not rename those.

Multi-site device monitoring. Windows agent (Tauri 2 + Rust) pings devices at each client site and
syncs to a Cloudflare Worker API (Hono + D1). The same Worker serves the React dashboard as static
assets at https://oneping.1dev.biz. Telegram alerts are sent by the Worker only.

**`PLAN.md` is the source of truth.** Work one phase at a time, tick its checkboxes, and finish each
phase's "Done when" checks before starting the next. Ask before changing the architecture, the D1
schema or the API contract in PLAN.md.

## Layout

| Path               | What                                                        |
| ------------------ | ----------------------------------------------------------- |
| `apps/api`         | Cloudflare Worker (Hono), D1 migrations in `migrations/`    |
| `apps/dashboard`   | React + Vite + TanStack Query + Tailwind v4                 |
| `apps/agent`       | Tauri 2 app: React UI in `src/`, Rust in `src-tauri/src/`   |
| `apps/agent-esp32` | ESP32 agent firmware (PlatformIO, C++; not a pnpm package)  |
| `packages/shared`  | Zod schemas + TS types for the API contract (source export) |

## Commands (run from repo root unless noted)

| Task                      | Command                                                                                             |
| ------------------------- | --------------------------------------------------------------------------------------------------- |
| Install                   | `pnpm install`                                                                                      |
| Build everything          | `pnpm -r build`                                                                                     |
| Typecheck                 | `pnpm typecheck`                                                                                    |
| Lint / format             | `pnpm lint` · `pnpm format` · `pnpm format:check`                                                   |
| Test (all)                | `pnpm test`                                                                                         |
| API dev (port 8787)       | `pnpm dev:api`                                                                                      |
| Dashboard dev (port 5173) | `pnpm dev:dashboard` (proxies `/api` to 8787)                                                       |
| Agent dev                 | `pnpm dev:agent`                                                                                    |
| Migrate D1 locally        | `pnpm --filter @netwatch/api db:migrate:local`                                                      |
| Migrate D1 remote         | `pnpm --filter @netwatch/api db:migrate:remote`                                                     |
| Regenerate Worker types   | `pnpm --filter @netwatch/api cf-typegen` (after editing wrangler.toml)                              |
| Deploy (API + dashboard)  | `pnpm --filter @netwatch/api run deploy` (builds the dashboard first)                               |
| Agent release             | `pnpm --filter @netwatch/agent release` (tauri build + stage installers for the dashboard)          |
| Rust fmt / lint / test    | in `apps/agent/src-tauri`: `cargo fmt` · `cargo clippy --all-targets -- -D warnings` · `cargo test` |
| Agent installer           | `pnpm --filter @netwatch/agent tauri build`                                                         |

Local API secrets go in `apps/api/.dev.vars` (copy `.dev.vars.example`; never commit it).

### Local dev data

`pnpm --filter @netwatch/api db:seed:local` (after `db:migrate:local`) creates, idempotently:

- company "Demo Company" with owner "Demo Admin", dev login `admin@netwatch.local` (`SEED_EMAIL`)
- site "Demo Site" with install key `DEMO-SITE-0000-0001` (`SEED_TELEGRAM_CHAT_ID` sets its chat)
- 5 devices, including `127.0.0.1` (always up) and `192.0.2.1` (TEST-NET, always down)

Locally the login page shows a **dev login** (name + email, `DEV_LOGIN=1` in `.dev.vars`); any
new email creates a new company. Google works locally if `.dev.vars` has the client ID/secret and
the OAuth client allows `http://localhost:5173/api/auth/google/callback`. The Telegram widget only
works on the domain set with BotFather, so test Telegram in production.

Trigger the cron locally: run `wrangler dev --test-scheduled`, then `curl "http://localhost:8787/__scheduled?cron=*+*+*+*+*"`.

### API tests

`apps/api/test/*.test.ts` run in workerd via `@cloudflare/vitest-plugin` (the renamed
vitest-pool-workers). Tests call the Worker in-process (`test/helpers.ts` → `call()`), every test
starts from empty tables, and Telegram is stubbed with `mockTelegram()` (spies on `fetch`).

### Agent

- Rust modules in `apps/agent/src-tauri/src`: `db.rs` (local SQLite, `user_version` migrations), `pinger.rs`
  (state machine + ping loop), `sync.rs` (register/config/heartbeat/flush loops), `state.rs`, `tray.rs`, `lib.rs`
  (Tauri wiring + commands `get_status`, `register`, `default_api_url`).
- Disconnect: site header PC strip → **Disconnect** (`POST /api/admin/sites/:id/agent/disconnect`) revokes the site's agents,
  sets the site to unknown (no offline alert) and devices to unknown; the agent then self-resets (below).
- Self-reset (0.1.8+): a revoked or removed agent gets 401 `{error: "Agent disconnected"}` (`AGENT_DISCONNECTED_ERROR`); agents 0.1.10+
  reset at once on it. Any other 401 resets after 5 min (0.1.8+), so a brief API fault never unregisters a PC. `state.reset_registration`
  clears config, devices and the event queue and the UI shows the connect form with a notice (API URL prefilled).
- 7-day log (0.1.9+): DB migration v2 `event_log` (device name + IP kept per event), written in `apply_ping_results`,
  purged after 7 days (`LOG_RETENTION_MS`), read by the `get_log` command; the window has Devices | Log (7 days) tabs.
- Local DB: `%APPDATA%com.netwatch.agentagent.db`. Delete it to re-run first-time registration.
- Headless runner (no UI) for testing against a local API:
  `cargo run --example headless -- --api http://localhost:8787 --key DEMO-SITE-0000-0001 --data ./tmp-agent`
- Default API URL comes from `NETWATCH_API_URL` at build time (falls back to `http://localhost:8787`).
- Autostart is only registered in release builds.
- A device's `ip` may be an IPv4/IPv6 address or a host name (`deviceAddressSchema`, lower-cased; the field keeps
  its name). `pinger.rs` `resolve()` looks names up through Windows DNS before each ping (IPv4 first); a name
  that does not resolve counts as a failed ping. Agents before 0.1.4 report such devices as DOWN, and the
  Add device dialog warns when the site's agent is older (`HOSTNAME_MIN_AGENT_VERSION`).

### Reports

- `GET /api/admin/reports/export?site_id&device_id&event&from&to&format=csv|xlsx[&sheet=events|summary]`
  (`apps/api/src/routes/reports.ts`). XLSX has Events + Summary sheets; CSV holds one table (`sheet`).
- Uptime maths is in `lib/reports.ts` (`downtimeWithin`): DOWN→UP pairs clipped to the range, the last
  transition before `from` decides if a device was already down, an ongoing outage runs to `to`/now.
  The period starts at `max(from, device.created_at)`. `event` narrows only the Events sheet.
- XLSX is written by hand (`lib/xlsx.ts`, zipped with `fflate`); dates are Excel serials shifted to UTC+7.
- CSV starts with a UTF-8 BOM and prefixes `'` to cells starting with `= + - @` (formula injection).

### Dashboard

- Routes (React Router 8, declarative): `/login`, `/join/:token`, `/company`, `/` overview, `/sites` list (`?q=&status=`), `/sites/:id?tab=devices|settings|install|events`, `/events`, `/versions`.
- `src/lib/api.ts` is the only place that calls the API (`credentials: 'include'`, throws `ApiError`).
  A 401 anywhere clears the cached `['me']` query, and `RequireAuth` redirects to `/login`.
- Event filters live in the URL (`site_id, device_id, event, from, to, page`); dates are `YYYY-MM-DD` in Phnom Penh time.
- `VITE_API_URL`: API base for the dashboard's own calls (empty = same origin; dev uses the Vite proxy).
  `VITE_AGENT_API_URL`: URL shown on the Install tab (`.env.development` sets it to `http://localhost:8787`).
- `.claude/launch.json` has a `dashboard` preview config (port 5173).

### Production

- Worker `netwatch-api` on custom domain `oneping.1dev.biz`; D1 `netwatch` (id in `wrangler.toml`).
  `[assets]` serves `apps/dashboard/dist` with SPA fallback; `run_worker_first = ["/api/*"]`.
- Secrets: `JWT_SECRET` (random, set), `TELEGRAM_BOT_TOKEN` (owner sets with `wrangler secret put`).
- `apps/dashboard/.env.production`: empty `VITE_API_URL` (same origin), agent URL = production.
- Installers: `release` copies the NSIS/MSI bundles to `apps/dashboard/public/downloads/` (gitignored)
  with `agent.json` (version, notes, size, sha256, exe signature) plus `OnePing-Agent-Compact.zip` (setup.exe + README.txt) and `OnePing-Agent.zip` (both installers + README.txt). They ship with the next deploy; the Install tab and the
  header **AGENT** button read `agent.json`. Links carry `?v=<sha>` so the edge cache never serves an
  older build. Downloads are public (they hold no secrets; registering needs an install key).
- Deploys: **ask the operator before every production deploy, remote migration or installer publish.**

### Agent updates (Phase 7)

- Version manager: dashboard `/versions` (`routes/updates.ts`). An owner approves the latest release for
  a site (`sites.agent_update_to`); `GET /api/agent/update?current=` then offers it (Tauri updater JSON,
  else 204). The release comes from `/downloads/agent.json` via the Worker `ASSETS` binding
  (`lib/releases.ts`; tests mock `releases.latest`).
- Agent: `src-tauri/src/update.rs` checks every 10 min and emits `update-available`; `src/UpdatePopup.tsx`
  shows Install now / Later. Installs are NSIS passive and restart the agent.
- **Force update** (owner, migration 0010 `sites.agent_update_force`): approve with `force: true`; `/api/agent/update` then sends
  `force: true` and the heartbeat `update_now`, so agents 0.1.5+ check at once and install without the popup.
  Older agents ignore it and show the popup. The site header and Sites list show the agent version (`components/AgentVersion.tsx`).
- **No offline alert during updates** (migration 0011 `sites.agent_updating_until`): agents 0.1.6+ call
  `POST /api/agent/updating` before installing, and a forced `/api/agent/update` offer sets it too (for 0.1.5). The cron
  skips the site-offline alert until then (`AGENT_UPDATE_GRACE_MS`, 10 min); later it alerts as usual.
- **UNSTABLE** (migration 0014 `sites.unstable_window/unstable_fails`, default 5/2, 0 = off; agent 0.1.11+, `pinger.rs` `Rules`):
  on a ping that answers, `unstable_fails`+ failures in the last `unstable_window` pings → UNSTABLE event + Telegram 🟡; back UP
  (no downtime) after `unstable_window` good pings in a row. DOWN still = `fail_threshold` fails in a row (a real outage never
  passes through UNSTABLE). Device status `unstable` is amber in the dashboard, agent and PDF; reports count only DOWN/UP.
- **Offline alert switch** (migration 0013 `sites.offline_alert`, default on): Settings → Agent offline alert. Off = the cron and
  heartbeat still flip the site offline/online and log `SITE_OFFLINE`/`SITE_ONLINE`, but send no Telegram message.
- **Agent PC info** (migration 0012 `agents.public_ip/local_ip`): each heartbeat stores `CF-Connecting-IP` as the public IP and,
  from agents 0.1.7, the PC name and LAN IPv4. Shown on the site page (`AgentPcInfo`) and in the Sites list (`AgentPcLine`).
- Signing: `release` signs with `~/.tauri/oneping-updater.key` (or `TAURI_SIGNING_PRIVATE_KEY`); the public
  key is in `tauri.conf.json`. Losing the private key means every PC must be reinstalled by hand.
- Bump the version in `tauri.conf.json`, `Cargo.toml` and `package.json` together (`release` checks the
  first two). Release notes: `pnpm --filter @netwatch/agent release -- --notes "..."`.

### Restart and auto restart (agent 0.1.12+, Windows and ESP32)

- Migration 0018: `sites.agent_restart_at` (asked on the dashboard, `POST /api/admin/sites/:id/agent/restart`, dropped after 10 min),
  `auto_restart_time` (HH:MM Phnom Penh, null = off; Settings → Auto restart), `last_auto_restart_at`.
- The server decides: `claimRestart` (`lib/restart.ts`) puts `restart: true` in one heartbeat answer per restart. A daily time missed by
  more than 15 min waits for the next day. Windows restarts the app only (`restart.rs`; a hidden window stays hidden), a board fully.

### Auto shutdown (Windows agent 0.1.13+, never ESP32)

- Migration 0019 `sites.auto_shutdown_time` (Settings → Auto shutdown, null = off). `claimShutdown` (`lib/shutdown.ts`) puts
  `shutdown: true` in one heartbeat answer per day; missed by more than 5 min = next day.
- Agent `shutdown.rs`: 5-min countdown on top of other windows (`ShutdownPopup.tsx`, `StatusView.shutdown_at`), Cancel = skip today; then
  `POST /api/agent/shutting-down` (sets `agent_shutdown_at`: no offline/online Telegram message) and `shutdown.exe /s /f /t 0`.
  Restarts and forced updates wait while it counts down. **Debug builds only print it**; `ONEPING_SHUTDOWN_WARNING_SEC` shortens the countdown there.

### Site map

- `sites.latitude/longitude` (migration 0004, both or neither). `components/SiteMap.tsx` (Leaflet + react-leaflet,
  OpenStreetMap tiles, no API key): `LocationPicker` (New site dialog, Settings → Location; click/drag pin,
  address search via OSM Nominatim limited to Cambodia, My location) and `SitesMap` on Overview (pins
  coloured by site status). Respect the OSM tile/Nominatim usage policies (light use, one search per click).

### Site logos and new-version prompt

- Logos: `site_logos` table (migration 0005; blob kept out of `sites`), `sites.logo_updated_at` versions the URL.
  `routes/logos.ts`: `PUT/GET/DELETE /api/admin/sites/:id/logo` (PNG/JPEG/WebP by magic bytes, ≤ 200 KB,
  served with nosniff + immutable cache). The dashboard resizes to 256 px WebP first (`components/SiteLogo.tsx`)
  and shows logos on site cards, the site header, Settings → Logo and map pins.
- New-version prompt: `vite.config.ts` bakes `__BUILD_ID__` and writes `dist/version.json`;
  `components/UpdatePrompt.tsx` checks it every 5 min and on tab focus (not in dev) and offers Reload now / Later.

### Telegram groups and daily PDF report

- Two chats per site: `telegram_chat_id` = alert log (DOWN/UP, site offline/online), `telegram_report_chat_id` =
  daily report (migration 0006, with `report_time` HH:MM Phnom Penh and `last_report_at`).
- `cron.ts` `sendDailyReports`: every minute, a site whose report time passed less than an hour ago and
  whose `last_report_at` is older gets the PDF for the 24 h before that time (claimed with a conditional
  UPDATE, released on a failed send so the next minute retries).
- Linking groups (like RoomRental, migration 0008): the site's `telegram_link_code` is sent in the group as
  `/connect <code>` (alert log) or `/report <code>` (report). Webhook `POST /api/telegram/webhook`
  (`routes/telegramLink.ts`, secret = sha256 of the bot token, so nothing to configure) saves the chat and its title,
  follows group→supergroup moves and replies in Khmer + English. `GET /api/admin/sites/:id/telegram` registers the
  webhook (https only, so local dev never takes over the live bot); `POST …/telegram/disconnect {kind}` clears a group
  and changes the code. Dashboard: `components/TelegramGroups.tsx` on Settings (polls every 5 s until linked).
- Topics (migration 0015 `telegram_topics`, per site + device type → chat + `message_thread_id`): sent as `/topic <code> <type>`
  inside a forum topic (`linkTopic` in telegramLink.ts; type must be a company device type, renames follow). Device DOWN/UP/UNSTABLE
  alerts of that type go to the topic; if that send fails (topic deleted) they go to the alert group. Site offline/online and
  untyped alerts always use the alert log. Settings → Telegram groups → Topics by device type (`TopicsSection`).
- Alert log / report in a topic (migration 0016 `sites.telegram_thread_id/telegram_report_thread_id`, null = General): send `/connect` or
  `/report` inside the topic; the stored title becomes `Group → # Topic`. Send through `sendSiteAlert` / `sendSiteReport`, which fall back
  to the group when the topic is deleted or closed.
- Messages: `groupMessage()` = `🏢 site` + Khmer line + English line (RoomRental style).
- PDF: `lib/dailyReport.ts` (data from `loadReport`) drawn with pdf-lib in `lib/pdf.ts`; standard fonts only cover
  Latin-1, so other characters (e.g. Khmer) print as "?". Sent with `sendTelegramDocument` (multipart).
- Routes (`routes/dailyReport.ts`): `GET /api/admin/sites/:id/daily-report` (PDF, last 24 h) and
  `POST .../daily-report/send` (to the report chat now). Settings → Daily report card in the dashboard.

### Device types and default devices

- `device_types` (per company, `name COLLATE NOCASE`) and `default_devices` (migration 0007). `devices.type` stores the
  type **name**; a rename (`PATCH /api/admin/device-types/:name`) updates devices and default devices and bumps the
  affected sites' `config_version`. A type in use cannot be removed. Device create/update store the company's spelling.
- New companies get `DEFAULT_DEVICE_TYPES` / `DEFAULT_SITE_DEVICES` (`lib/companySeed.ts`); `POST /sites` copies the
  company's default devices unless `add_default_devices: false` (tests' `setupSite` passes false).
- Address `gateway` = the agent PC's default gateway (`pinger.rs`, netdev), read on every ping.
- Dashboard: Company page → Device types and Default devices cards (`components/DeviceSettings.tsx`, owners edit).

### ESP32 agent (`apps/agent-esp32`, see its README.md)

- Boards WT32-ETH01 and ESP32-P4-Function-EV-Board (`src/board.h`, envs in platformio.ini): LAN first, saved WiFi as fallback, setup page on the board. Same API as the Windows agent, no changes to it.
- Version `0.1.14-esp32` = the Windows version it matches + `-esp32`. `compareVersions` ignores the suffix (feature gates work);
  `isEsp32Agent`/`canUpdateAgent` (`packages/shared/src/updates.ts`) keep Windows installers and ESP32 firmware apart.
- Firmware from the dashboard (0.1.12+, always forced): `node apps/agent-esp32/scripts/release.mjs --notes "..."` stages one image per
  board + `/downloads/firmware.json` (`releases.firmware`); the board asks `/api/agent/update?current=&board=` (`UPDATE_BOARD` in
  `board.h`: chip revision + panel) and `src/firmware.cpp` checks the SHA-256 and goes back to the old image if it cannot connect.
- `lib/core/monitor.cpp` is a port of `Rules` in `pinger.rs`: change both together.
- P4 screen: `screen.cpp` (`SCREEN_PANEL` in `board.h`: EK79007 or JD9165 v1/v2, tables in `panels.h`; touch GT911), `ui.cpp` (LVGL): status when connected, else QR + ID code only.
  Settings on the screen (0.1.14+): double tap = screen off/on (`lib/core/tap.h`), web page password, Disconnect (local only: the API is not told).
- Connect a board (migration 0017 `pairings`, `routes/pairing.ts`): the board polls `POST /api/agent/pair` with a secret and shows
  `/pair/<code>`; dashboard `/pair` (ID code or camera, `components/QrScanner.tsx`) → pick the site → the next poll returns the token.
- `src/dev_capture.h` (ignored) opens `/screen.raw` without login: delete it before building real firmware.
- Build from PowerShell, one env at a time: `~/.platformio/penv/Scripts/pio.exe run -e <env>`; logic tests `pio test -e native` with
  `~/.platformio/packages/toolchain-gccmingw32/bin` on PATH.

### Network scan (agent 0.1.5+)

- Devices tab → **Scan network** (`pages/site/ScanDialog.tsx`). `POST /api/admin/sites/:id/scans {range?}` creates a pending
  scan (`scans` table, migration 0009, last 5 kept); the heartbeat response carries `scan`; the agent reports
  `POST /api/agent/scans/:id` (running → done/failed). Pending > 3 min or running > 10 min is marked failed.
- Ranges (`parseScanRange` in `packages/shared/src/scan.ts`, same rules in `scan.rs`): CIDR, `a-b` or one IP, private
  IPv4 only, ≤ 1024 addresses; empty = the PC's own network (cut to /24 if bigger than /22).
- Agent `src-tauri/src/scan.rs`: ping sweep (64 at once) + `arp -a` (finds hosts that block ping) + TCP `SCAN_PORTS`
  - reverse DNS/NetBIOS names. Type guess (`guessDeviceType`) from ports / gateway / name; the dialog maps it to a
    company type and adds the chosen rows as devices.

### Logo

- Source art in `assets/brand/` (`oneping-logo.png` original, `oneping-mark.png` emblem, `app-icon.png` = emblem on a white disc).
- Dashboard `public/`: `logo-mark.png` (header), `logo.png` (sign-in pages), `favicon.png`, `apple-touch-icon.png`.
  Agent: `public/logo-mark.png`; app/tray icons from `pnpm --filter @netwatch/agent tauri icon ../../assets/brand/app-icon.png`
  (delete the android/ios folders it adds).

### Mobile and PWA

- Below `md` (768 px) the header keeps logo, AGENT and Log out; page links move to a bottom tab bar (`BottomNav` in
  `Layout.tsx`). Sites, Devices and Events render cards on phones (`md:hidden`) and tables from `md` up. Page grids use
  `grid-cols-1` so wide tables scroll inside their card instead of widening the page.
- PWA: `public/manifest.webmanifest`, icons `icon-192/512` + `icon-maskable-512` (from `assets/brand/oneping-mark.png`),
  `public/sw.js` (registered in production builds only, `components/InstallApp.tsx`): pages network-first with the
  cached shell offline, `/assets/*` cache-first; `/api`, `/downloads` and `/version.json` are never cached. Bump
  `CACHE` in sw.js when its rules change. `InstallAppBanner` offers Install (Android) or the Add to Home Screen hint (iPhone).
  Installed app only (display-mode standalone): `lockZoomInInstalledApp` stops pinch / double-tap / input-focus zoom (viewport
  `user-scalable=no`, iOS `gesturestart` cancelled, `html.pwa` 16 px inputs); a browser tab still zooms. Leaflet still pinch-zooms the map.
  The Claude browser pane cannot register service workers; test in Chrome.

### Language (English / Khmer)

- Header (and sign-in pages) **ខ្មែរ / EN** switch, saved in localStorage `oneping.lang`. `src/lib/i18n.ts`: `t('English text', {vars})` looks the
  text up in `src/lib/km.ts` (keyed by the English text, `{name}` placeholders); a missing entry shows English and warns
  `[i18n] no Khmer` in the dev console. Switching re-mounts `<App>` (`Root` in main.tsx), so plain `t()` calls work anywhere.
- New UI text: wrap it in `t()` and add the Khmer to `km.ts`. API error messages, user data and brand words stay as they are.
- Khmer fonts are in the font stacks (Khmer UI / Noto Sans Khmer); `:lang(km)` drops letter-spacing and bumps 10–11 px labels.

### UI theme

White background, black text, "terminal" style (`src/index.css`): dot-grid background, mono uppercase labels
(`Label`), entrance animations (`animate-rise`, `.stagger` + `staggerStyle(i)`), pointer glow on
cards (`Card glow` / `trackGlow`), pulsing status dots. Red/green are only for status.
Respects `prefers-reduced-motion`.

### Accounts (Phase 6)

- Tables `companies`, `users` (one company each, role owner|member), `user_identities`
  (provider google|telegram|dev + subject), `invites` (sha256 of the link token, 7 days, single use);
  `sites.company_id`.
- `/api/auth/*` (`routes/auth.ts`): providers, Google code flow + PKCE (`lib/oauth.ts`), Telegram widget
  callback (HMAC check), invites, dev login, logout. The sign-in rule is in `lib/identity.ts`
  (`completeSignIn`): known identity → log in; signed in → link; invite cookie → join; else new company.
- `userAuth` loads `{id, company_id, role}` from D1 on every request (`c.get('user')`), so role
  changes and removals apply at once. Every site/device/event/report query filters by
  `company_id`; another company's ids answer 404. Team routes are in `routes/company.ts`
  (`requireOwner`, at least one owner is kept).
- Vars `APP_URL`, `GOOGLE_CLIENT_ID`, `TELEGRAM_BOT_USERNAME`; secret `GOOGLE_CLIENT_SECRET`.
- Dashboard: `/login`, `/join/:token`, `/company`; `components/SignIn.tsx` (Google button,
  Telegram widget, dev login).

## Conventions

- TypeScript strict, no `any` (ESLint enforces). Rust: no `unwrap()` outside tests (clippy `unwrap_used = deny`).
- Times stored as UTC unix ms; display in `Asia/Phnom_Penh`.
- IDs are UUID v4. Event IDs are generated by the agent so event ingest is idempotent.
- Any change to a site's settings or devices bumps `sites.config_version` in the same transaction.
- Validate every request body with the Zod schemas in `packages/shared`.
- Agent tokens are `<agent_id>.<secret>`; only the SHA-256 of the whole token is stored.
- Never log tokens. The Telegram bot token never leaves the Worker.
- Small commits per task; run `pnpm -r build`, `pnpm lint` and tests before committing.

## Toolchain notes

- pnpm 12; build scripts are allow-listed in `pnpm-workspace.yaml` (`allowBuilds`).
- TypeScript is pinned to `~6.0` because typescript-eslint does not support TS 7 yet.
- `packages/shared` is consumed as TypeScript source (no emit); its `build` is a typecheck.
