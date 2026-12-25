//! Talks to the Worker API: register, config pull, heartbeat, and offline-queue flush.

use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, Result, anyhow, bail};
use reqwest::StatusCode;
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::model::{AgentConfig, now_ms};
use crate::state::{AGENT_VERSION, AgentState, Credentials};

pub const CONFIG_EVERY: Duration = Duration::from_secs(60);
pub const HEARTBEAT_EVERY: Duration = Duration::from_secs(60);
pub const HEARTBEAT_MIN_GAP: Duration = Duration::from_secs(5);
pub const FLUSH_EVERY: Duration = Duration::from_secs(10);
pub const MAX_BACKOFF: Duration = Duration::from_secs(300);
/// Matches the API's batch limit.
pub const FLUSH_BATCH: usize = 500;

#[derive(Debug)]
pub struct Unauthorized {
    /// The API said this agent was disconnected (revoked, or its site deleted).
    pub disconnected: bool,
}

/// The 401 `error` of a disconnected agent (`AGENT_DISCONNECTED_ERROR` in packages/shared).
pub const AGENT_DISCONNECTED_ERROR: &str = "Agent disconnected";
impl std::fmt::Display for Unauthorized {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("agent token rejected (revoked, or site deleted) — register again")
    }
}
impl std::error::Error for Unauthorized {}

fn url(base: &str, path: &str) -> String {
    format!("{}{path}", base.trim_end_matches('/'))
}

pub fn normalize_api_url(input: &str) -> Result<String> {
    let s = input.trim().trim_end_matches('/');
    let parsed = reqwest::Url::parse(s).context("API URL is not a valid URL")?;
    if !matches!(parsed.scheme(), "http" | "https") {
        bail!("API URL must start with http:// or https://");
    }
    Ok(s.to_string())
}

async fn check(res: reqwest::Response) -> Result<reqwest::Response> {
    #[derive(Deserialize)]
    struct ApiError {
        error: String,
    }
    let status = res.status();
    if status == StatusCode::UNAUTHORIZED {
        let error = res
            .json::<ApiError>()
            .await
            .map(|e| e.error)
            .unwrap_or_default();
        return Err(anyhow!(Unauthorized {
            disconnected: error == AGENT_DISCONNECTED_ERROR
        }));
    }
    if !status.is_success() && status != StatusCode::NOT_MODIFIED {
        let msg = res
            .json::<ApiError>()
            .await
            .map(|e| e.error)
            .unwrap_or_default();
        bail!(
            "API returned {status}{}",
            if msg.is_empty() {
                String::new()
            } else {
                format!(": {msg}")
            }
        );
    }
    Ok(res)
}

/// How long the API must keep rejecting this agent before it resets itself (so a brief API
/// fault never unregisters a working PC).
pub const RESET_AFTER_REJECTED_MS: i64 = 5 * 60 * 1000;

pub const RESET_NOTICE: &str = "This PC was disconnected: its site was deleted or the agent was removed. Its local data was cleared. Enter an install key to connect it again.";

/// Reset at once when the API says "disconnected"; after 5 minutes of any other rejection.
fn should_reset(disconnected: bool, rejected_ms: i64) -> bool {
    disconnected || rejected_ms >= RESET_AFTER_REJECTED_MS
}

fn note(state: &AgentState, r: &Result<impl Sized>) {
    match r {
        Ok(_) => state.record_success(now_ms()),
        Err(e) if e.is::<Unauthorized>() => {
            state.record_failure(e, true);
            let disconnected = e
                .downcast_ref::<Unauthorized>()
                .is_some_and(|u| u.disconnected);
            if should_reset(disconnected, state.rejected_for(now_ms())) {
                match state.reset_registration(RESET_NOTICE) {
                    Ok(()) => eprintln!("agent disconnected: reset, waiting for a new install key"),
                    Err(e) => eprintln!("could not reset the agent: {e:#}"),
                }
            }
        }
        Err(e) => state.record_failure(e, false),
    }
}

#[derive(Deserialize)]
struct RegisterResponse {
    agent_id: String,
    agent_token: String,
    site_id: String,
}

/// This PC's name.
fn hostname() -> String {
    std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .unwrap_or_else(|_| "unknown".into())
}

/// This PC's LAN IPv4 on its default network interface (a private address preferred).
fn local_ip() -> Option<String> {
    let iface = netdev::get_default_interface().ok()?;
    let ips: Vec<_> = iface.ipv4.iter().map(|n| n.addr()).collect();
    ips.iter()
        .find(|ip| ip.is_private())
        .or_else(|| ips.first())
        .map(ToString::to_string)
}

/// Registers with an install key, then pulls config immediately.
pub async fn register(state: &Arc<AgentState>, api_url: &str, install_key: &str) -> Result<()> {
    let api_url = normalize_api_url(api_url)?;
    let hostname = hostname();
    let res = state
        .http
        .post(url(&api_url, "/api/agent/register"))
        .json(&json!({ "install_key": install_key.trim(), "hostname": hostname, "version": AGENT_VERSION }))
        .send()
        .await
        .context("cannot reach the API")?;
    if res.status() == StatusCode::UNAUTHORIZED {
        bail!("Invalid install key");
    }
    let reg: RegisterResponse = check(res).await?.json().await?;
    state.save_registration(&api_url, &reg.agent_id, &reg.agent_token, &reg.site_id)?;
    let r = fetch_config(state).await;
    note(state, &r);
    r?;
    state.registered.notify_waiters();
    state.config_refresh.notify_one();
    Ok(())
}

/// `GET /config?v=` — returns true when a new config was applied.
pub async fn fetch_config(state: &Arc<AgentState>) -> Result<bool> {
    let creds = creds(state)?;
    let v = state.config_version().unwrap_or(0);
    let res = state
        .http
        .get(url(&creds.api_url, &format!("/api/agent/config?v={v}")))
        .bearer_auth(&creds.token)
        .send()
        .await?;
    let res = check(res).await?;
    if res.status() == StatusCode::NOT_MODIFIED {
        return Ok(false);
    }
    let cfg: AgentConfig = res.json().await.context("bad config response")?;
    state.set_config(cfg)?;
    Ok(true)
}

#[derive(Serialize)]
struct HeartbeatStatus<'a> {
    device_id: &'a str,
    status: &'static str,
    latency_ms: Option<u32>,
}

#[derive(Deserialize)]
struct HeartbeatResponse {
    config_version: i64,
    /// A network scan the dashboard asked for (API with scans; absent on older APIs).
    #[serde(default)]
    scan: Option<crate::scan::ScanRequest>,
    /// A forced update is waiting: check for it now.
    #[serde(default)]
    update_now: bool,
    /// Restart now: asked on the dashboard, or the site's daily restart time.
    #[serde(default)]
    restart: bool,
    /// The site's daily shutdown time: warn, then shut the PC down.
    #[serde(default)]
    shutdown: bool,
}

/// Tells the API an update is about to install, so the restart does not raise a site-offline
/// alert.
pub async fn announce_update(state: &AgentState) -> Result<()> {
    let creds = creds(state)?;
    let res = state
        .http
        .post(url(&creds.api_url, "/api/agent/updating"))
        .bearer_auth(&creds.token)
        .send()
        .await?;
    check(res).await?;
    Ok(())
}

/// Tells the API this PC is shutting down on schedule, so going offline raises no alert.
pub async fn announce_shutdown(state: &AgentState) -> Result<()> {
    let creds = creds(state)?;
    let res = state
        .http
        .post(url(&creds.api_url, "/api/agent/shutting-down"))
        .bearer_auth(&creds.token)
        .send()
        .await?;
    check(res).await?;
    Ok(())
}

pub async fn heartbeat(state: &Arc<AgentState>) -> Result<()> {
    let creds = creds(state)?;
    let views = state.device_views();
    let statuses: Vec<_> = views
        .iter()
        .map(|d| HeartbeatStatus {
            device_id: &d.id,
            status: d.status.as_str(),
            latency_ms: d.latency_ms,
        })
        .collect();
    let res = state
        .http
        .post(url(&creds.api_url, "/api/agent/heartbeat"))
        .bearer_auth(&creds.token)
        .json(&json!({
            "statuses": statuses,
            "agent_version": AGENT_VERSION,
            "hostname": hostname(),
            "local_ip": local_ip(),
        }))
        .send()
        .await?;
    let hb: HeartbeatResponse = check(res).await?.json().await?;
    if Some(hb.config_version) != state.config_version() {
        state.config_refresh.notify_one();
    }
    if hb.update_now {
        state.update_check.notify_one();
    }
    if hb.restart {
        state.restart.notify_one();
    }
    if hb.shutdown {
        state.shutdown.notify_one();
    }
    if let Some(req) = hb.scan {
        crate::scan::start(state.clone(), req);
    }
    Ok(())
}

/// Sends queued events in batches; marks accepted ids synced. Returns how many were accepted.
pub async fn flush_queue(state: &Arc<AgentState>) -> Result<usize> {
    let creds = creds(state)?;
    let mut total = 0;
    loop {
        let batch = state.db().unsynced(FLUSH_BATCH)?;
        if batch.is_empty() {
            break;
        }
        #[derive(Deserialize)]
        struct Accepted {
            accepted: Vec<String>,
        }
        let res = state
            .http
            .post(url(&creds.api_url, "/api/agent/events"))
            .bearer_auth(&creds.token)
            .json(&json!({ "events": batch }))
            .send()
            .await?;
        let acc: Accepted = check(res).await?.json().await?;
        state.db().mark_synced(&acc.accepted)?;
        total += acc.accepted.len();
        if acc.accepted.is_empty() || batch.len() < FLUSH_BATCH {
            break;
        }
    }
    state.db().purge_old(now_ms())?;
    state.db().purge_log(now_ms())?;
    Ok(total)
}

fn creds(state: &AgentState) -> Result<Credentials> {
    state.credentials().ok_or_else(|| anyhow!("not registered"))
}

pub(crate) async fn wait_registered(state: &AgentState) {
    while !state.is_registered() {
        tokio::select! {
            _ = state.registered.notified() => {}
            _ = tokio::time::sleep(Duration::from_secs(5)) => {}
        }
    }
}

pub async fn config_loop(state: Arc<AgentState>) {
    loop {
        wait_registered(&state).await;
        let r = fetch_config(&state).await;
        note(&state, &r);
        tokio::select! {
            _ = tokio::time::sleep(CONFIG_EVERY) => {}
            _ = state.config_refresh.notified() => {}
        }
    }
}

/// Heartbeat every 60 s, and early (at most every 5 s) when a device changes status so the
/// dashboard shows fresh statuses right after start-up or a recovery.
pub async fn heartbeat_loop(state: Arc<AgentState>) {
    loop {
        wait_registered(&state).await;
        let r = heartbeat(&state).await;
        note(&state, &r);
        tokio::time::sleep(HEARTBEAT_MIN_GAP).await;
        tokio::select! {
            _ = tokio::time::sleep(HEARTBEAT_EVERY - HEARTBEAT_MIN_GAP) => {}
            _ = state.status_changed.notified() => {}
        }
    }
}

/// Flushes every 10 s (or right after an event is queued); exponential backoff on failure.
pub async fn flush_loop(state: Arc<AgentState>) {
    let mut delay = FLUSH_EVERY;
    loop {
        wait_registered(&state).await;
        let r = flush_queue(&state).await;
        // An empty queue makes no API call: it says nothing about the connection.
        if !matches!(r, Ok(0)) {
            note(&state, &r);
        }
        match r {
            Ok(_) => {
                delay = FLUSH_EVERY;
                tokio::select! {
                    _ = tokio::time::sleep(delay) => {}
                    _ = state.events_queued.notified() => {}
                }
            }
            Err(_) => {
                delay = next_backoff(delay);
                tokio::time::sleep(delay).await;
            }
        }
    }
}

pub fn next_backoff(current: Duration) -> Duration {
    (current * 2).min(MAX_BACKOFF)
}

/// Runs every background loop until the process exits.
pub async fn run_loops(state: Arc<AgentState>) {
    tokio::join!(
        crate::pinger::ping_loop(state.clone()),
        config_loop(state.clone()),
        heartbeat_loop(state.clone()),
        flush_loop(state),
    );
}

#[cfg(test)]
mod tests {
    #[test]
    fn disconnected_resets_at_once_other_rejections_after_five_minutes() {
        assert!(super::should_reset(true, 0));
        assert!(!super::should_reset(false, 60_000));
        assert!(super::should_reset(false, super::RESET_AFTER_REJECTED_MS));
    }

    use super::*;

    #[test]
    fn backoff_doubles_up_to_five_minutes() {
        let mut d = FLUSH_EVERY;
        let mut seen = vec![];
        for _ in 0..7 {
            d = next_backoff(d);
            seen.push(d.as_secs());
        }
        assert_eq!(seen, [20, 40, 80, 160, 300, 300, 300]);
    }

    #[test]
    fn api_url_is_validated_and_trimmed() {
        assert_eq!(
            normalize_api_url(" http://localhost:8787/ ").unwrap(),
            "http://localhost:8787"
        );
        assert!(normalize_api_url("ftp://x").is_err());
        assert!(normalize_api_url("nope").is_err());
    }
}
