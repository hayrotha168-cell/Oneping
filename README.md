# NetWatch

Multi-site device monitoring. A small Windows agent at each client site pings the site's devices
(routers, switches, NVRs, cameras, servers) and reports to a Cloudflare Worker. The Worker keeps the
history in D1, sends Telegram alerts and serves the dashboard.

- Dashboard and API: **https://oneping.1dev.biz**
- Design and roadmap: [PLAN.md](PLAN.md) · developer notes: [CLAUDE.md](CLAUDE.md)

## Set up a client site

You need an admin login for the dashboard and an always-on Windows 10/11 PC on the site's network.

1. **Create the site.** In the dashboard, click **+ New site**, enter its name, then add its devices
   (name, IP address, type) on the **Devices** tab.
2. **Alerts (optional).** On the **Settings** tab, enter the Telegram chat or group ID that should
   receive alerts, save, then click **Send test message**. Add the NetWatch bot to the group first.
3. **Download the agent.** Open the site's **Install** tab and download **Setup (.exe)**. The MSI
   is for IT departments that deploy software by Group Policy. The header's **AGENT** button gets
   the same setup file.
4. **Install it on the site PC.** Run the setup. Windows SmartScreen may warn because the installer
   is not code-signed yet: click **More info → Run anyway**.
5. **Register.** NetWatch Agent opens after installing. The API URL is already filled in
   (`https://oneping.1dev.biz`). Paste the **install key** from the Install tab and click
   **Register**.
6. **Check.** Within a minute the site shows **ONLINE** in the dashboard and its devices turn up or
   down. The agent starts with Windows and lives in the system tray; closing its window keeps it
   running. Use the tray menu's **Quit** to stop it.

If the PC loses internet, the agent keeps pinging and queues events, then sends them when the
connection returns. A site whose agent has not checked in for 3 minutes is marked offline and
alerted.

**Moving or reinstalling the agent:** install it on the new PC and register with the same key.
If the key may have leaked, use **Rotate key** on the Install tab; agents already registered keep
working.

## Operator tasks

Run from the repository root (Cloudflare login: `pnpm --filter @netwatch/api exec wrangler login`).

| Task                                                         | Command                                                                        |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------ |
| Create or reset a dashboard admin (prompts for the password) | `pnpm --filter @netwatch/api admin:create -- --email you@example.com --remote` |
| Set the Telegram bot token                                   | `pnpm --filter @netwatch/api exec wrangler secret put TELEGRAM_BOT_TOKEN`      |
| Apply new D1 migrations                                      | `pnpm --filter @netwatch/api db:migrate:remote`                                |
| Build and stage new agent installers                         | `pnpm --filter @netwatch/agent release`                                        |
| Deploy the API, dashboard and staged installers              | `pnpm --filter @netwatch/api run deploy`                                       |

Bump `version` in `apps/agent/src-tauri/tauri.conf.json` (and `Cargo.toml`) before each agent
release. Agents do not update themselves yet: install the new setup over the old one.

## Development

See [CLAUDE.md](CLAUDE.md) for the layout, commands, local seed data and tests.
