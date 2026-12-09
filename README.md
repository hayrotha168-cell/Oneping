# OnePing

Multi-site device monitoring. A small Windows agent at each client site pings the site's devices
(routers, switches, NVRs, cameras, servers) and reports to a Cloudflare Worker. The Worker keeps the
history in D1, sends Telegram alerts and serves the dashboard.

- Dashboard and API: **https://oneping.1dev.biz**
- Design and roadmap: [PLAN.md](PLAN.md) · developer notes: [CLAUDE.md](CLAUDE.md)

## Accounts and companies

Sign in on the dashboard with **Google** or **Telegram**. Your first sign-in creates your
**company**; you are its owner. A company has any number of sites, each with its own devices,
agent and Telegram alerts. Companies never see each other's data.

- **Invite teammates:** Company → Invite people → create a link (Member or Owner) and send it.
  It works once and expires after 7 days. Members manage sites and devices; owners also manage
  the team and the company name.
- **Sign in with both:** Company → Your sign-in methods → link Google and Telegram to the same
  account.

## Set up a client site

You need a dashboard account and an always-on Windows 10/11 PC on the site's network.

1. **Create the site.** In the dashboard, click **+ New site**, enter its name, then add its devices
   (name, IP address, type) on the **Devices** tab.
2. **Alerts (optional).** On the **Settings** tab, enter the Telegram chat or group ID that should
   receive alerts, save, then click **Send test message**. Add the OnePing bot to the group first.
3. **Download the agent.** Open the site's **Install** tab and download **Setup (.exe)**. The MSI
   is for IT departments that deploy software by Group Policy. The header's **AGENT** button gets
   the same setup file.
4. **Install it on the site PC.** Run the setup. Windows SmartScreen may warn because the installer
   is not code-signed yet: click **More info → Run anyway**.
5. **Register.** OnePing Agent opens after installing. The API URL is already filled in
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

## Update the agent on site PCs

1. Bump the agent version, run the release command below, and deploy.
2. In the dashboard open **Versions** and click **Update** for a site (or **Update all**). Only owners can.
3. That PC shows a popup; the agent installs when someone there clicks **Install now** and restarts.

Agents before 0.1.3 cannot update themselves: install 0.1.3 on those PCs by hand once.
Back up `C:Users<you>.taurioneping-updater.key`: without it new versions cannot be signed.

## Operator tasks

Run from the repository root (Cloudflare login: `pnpm --filter @netwatch/api exec wrangler login`).

| Task                                            | Command                                                                   |
| ----------------------------------------------- | ------------------------------------------------------------------------- |
| Set the Telegram bot token                      | `pnpm --filter @netwatch/api exec wrangler secret put TELEGRAM_BOT_TOKEN` |
| Apply new D1 migrations                         | `pnpm --filter @netwatch/api db:migrate:remote`                           |
| Build and stage new agent installers            | `pnpm --filter @netwatch/agent release -- --notes "What changed"`         |
| Deploy the API, dashboard and staged installers | `pnpm --filter @netwatch/api run deploy`                                  |

### Turn on Google and Telegram sign-in (once)

Nobody can sign in to production until at least one of these is configured.

**Google**

1. In Google Cloud Console → APIs & Services → Credentials, create an **OAuth client ID** of type
   _Web application_ (set up the consent screen first if asked).
2. Authorised redirect URI: `https://oneping.1dev.biz/api/auth/google/callback`
3. Put the **client ID** in `apps/api/wrangler.toml` → `[vars] GOOGLE_CLIENT_ID`, then store the
   secret: `pnpm --filter @netwatch/api exec wrangler secret put GOOGLE_CLIENT_SECRET`.

**Telegram**

1. In @BotFather send `/setdomain`, pick the alert bot and enter `oneping.1dev.biz`.
2. Store the bot token (the username is looked up from it automatically):
   `TELEGRAM_BOT_TOKEN` is set (the same token sends alerts and checks logins).

Then deploy: `pnpm --filter @netwatch/api run deploy`.

Bump `version` in `apps/agent/src-tauri/tauri.conf.json` (and `Cargo.toml`) before each agent
release. Agents do not update themselves yet: install the new setup over the old one.

## Development

See [CLAUDE.md](CLAUDE.md) for the layout, commands, local seed data and tests.
