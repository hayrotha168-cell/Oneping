# NetWatch

Multi-site device monitoring. Windows agent (Tauri 2 + Rust) pings devices at each client site and
syncs to a Cloudflare Worker API (Hono + D1). The same Worker serves the React dashboard as static
assets at https://oneping.1dev.biz. Telegram alerts are sent by the Worker only.

**`PLAN.md` is the source of truth.** Work one phase at a time, tick its checkboxes, and finish each
phase's "Done when" checks before starting the next. Ask before changing the architecture, the D1
schema or the API contract in PLAN.md.

## Layout

| Path              | What                                                        |
| ----------------- | ----------------------------------------------------------- |
| `apps/api`        | Cloudflare Worker (Hono), D1 migrations in `migrations/`    |
| `apps/dashboard`  | React + Vite + TanStack Query + Tailwind v4                 |
| `apps/agent`      | Tauri 2 app: React UI in `src/`, Rust in `src-tauri/src/`   |
| `packages/shared` | Zod schemas + TS types for the API contract (source export) |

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
| Create/reset admin        | `pnpm --filter @netwatch/api admin:create -- --email <email> [--remote]` (hidden password prompt)   |
| Agent release             | `pnpm --filter @netwatch/agent release` (tauri build + stage installers for the dashboard)          |
| Rust fmt / lint / test    | in `apps/agent/src-tauri`: `cargo fmt` · `cargo clippy --all-targets -- -D warnings` · `cargo test` |
| Agent installer           | `pnpm --filter @netwatch/agent tauri build`                                                         |

Local API secrets go in `apps/api/.dev.vars` (copy `.dev.vars.example`; never commit it).

### Local dev data

`pnpm --filter @netwatch/api db:seed:local` (after `db:migrate:local`) creates, idempotently:

- admin `admin@netwatch.local` / `netwatch-dev` (override with `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD`)
- site "Demo Site" with install key `DEMO-SITE-0000-0001` (`SEED_TELEGRAM_CHAT_ID` sets its chat)
- 5 devices, including `127.0.0.1` (always up) and `192.0.2.1` (TEST-NET, always down)

Trigger the cron locally: run `wrangler dev --test-scheduled`, then `curl "http://localhost:8787/__scheduled?cron=*+*+*+*+*"`.

### API tests

`apps/api/test/*.test.ts` run in workerd via `@cloudflare/vitest-plugin` (the renamed
vitest-pool-workers). Tests call the Worker in-process (`test/helpers.ts` → `call()`), every test
starts from empty tables, and Telegram is stubbed with `mockTelegram()` (spies on `fetch`).

### Agent

- Rust modules in `apps/agent/src-tauri/src`: `db.rs` (local SQLite, `user_version` migrations), `pinger.rs`
  (state machine + ping loop), `sync.rs` (register/config/heartbeat/flush loops), `state.rs`, `tray.rs`, `lib.rs`
  (Tauri wiring + commands `get_status`, `register`, `default_api_url`).
- Local DB: `%APPDATA%com.netwatch.agentagent.db`. Delete it to re-run first-time registration.
- Headless runner (no UI) for testing against a local API:
  `cargo run --example headless -- --api http://localhost:8787 --key DEMO-SITE-0000-0001 --data ./tmp-agent`
- Default API URL comes from `NETWATCH_API_URL` at build time (falls back to `http://localhost:8787`).
- Autostart is only registered in release builds.

### Reports

- `GET /api/admin/reports/export?site_id&device_id&event&from&to&format=csv|xlsx[&sheet=events|summary]`
  (`apps/api/src/routes/reports.ts`). XLSX has Events + Summary sheets; CSV holds one table (`sheet`).
- Uptime maths is in `lib/reports.ts` (`downtimeWithin`): DOWN→UP pairs clipped to the range, the last
  transition before `from` decides if a device was already down, an ongoing outage runs to `to`/now.
  The period starts at `max(from, device.created_at)`. `event` narrows only the Events sheet.
- XLSX is written by hand (`lib/xlsx.ts`, zipped with `fflate`); dates are Excel serials shifted to UTC+7.
- CSV starts with a UTF-8 BOM and prefixes `'` to cells starting with `= + - @` (formula injection).

### Dashboard

- Routes (React Router 8, declarative): `/login`, `/` overview, `/sites/:id?tab=devices|settings|install|events`, `/events`.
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
  with `agent.json` (version, size, sha256). They ship with the next deploy; the Install tab and the
  header **AGENT** button read `agent.json`. Links carry `?v=<sha>` so the edge cache never serves an
  older build. Downloads are public (they hold no secrets; registering needs an install key).

### UI theme

Black & white "terminal" style (`src/index.css`): dot-grid background, mono uppercase labels
(`Label`), entrance animations (`animate-rise`, `.stagger` + `staggerStyle(i)`), pointer glow on
cards (`Card glow` / `trackGlow`), pulsing status dots. Red/green are only for status.
Respects `prefers-reduced-motion`.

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
