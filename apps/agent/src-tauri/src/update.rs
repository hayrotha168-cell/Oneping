//! Agent self-update. The API offers an update only after a company owner approved it for this
//! site (`GET /api/agent/update`). The agent then shows a popup and installs only when the PC
//! user clicks "Install now", unless the owner forced the update (`"force": true`): then it
//! installs at once. Packages are verified against the public key in tauri.conf.json.

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use anyhow::{Context, Result, anyhow};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Runtime};
use tauri_plugin_updater::{Update, UpdaterExt};

use crate::state::AgentState;

const FIRST_CHECK_AFTER: Duration = Duration::from_secs(30);
const CHECK_EVERY: Duration = Duration::from_secs(10 * 60);
/// "Later" hides the popup for this long (the same version only).
const SNOOZE: Duration = Duration::from_secs(4 * 60 * 60);

pub const UPDATE_EVENT: &str = "update-available";

#[derive(Debug, Clone, Serialize)]
pub struct UpdateInfo {
    pub version: String,
    pub current_version: String,
    pub notes: Option<String>,
}

#[derive(Default)]
pub struct Updates {
    pending: Mutex<Option<Update>>,
    snoozed: Mutex<Option<(String, Instant)>>,
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

fn info(u: &Update) -> UpdateInfo {
    UpdateInfo {
        version: u.version.clone(),
        current_version: u.current_version.clone(),
        notes: u.body.clone(),
    }
}

impl Updates {
    pub fn pending(&self) -> Option<UpdateInfo> {
        lock(&self.pending).as_ref().map(info)
    }

    pub fn snooze(&self) {
        if let Some(u) = lock(&self.pending).as_ref() {
            *lock(&self.snoozed) = Some((u.version.clone(), Instant::now() + SNOOZE));
        }
    }

    fn is_snoozed(&self, version: &str) -> bool {
        matches!(&*lock(&self.snoozed), Some((v, until)) if v == version && Instant::now() < *until)
    }

    fn take(&self) -> Option<Update> {
        lock(&self.pending).take()
    }
}

/// The update endpoint for this agent: `<api>/api/agent/update?current=<version>`.
pub fn endpoint(api_url: &str, current: &str) -> Result<url::Url> {
    let mut u = url::Url::parse(&format!(
        "{}/api/agent/update",
        api_url.trim_end_matches('/')
    ))
    .context("invalid API URL")?;
    u.query_pairs_mut().append_pair("current", current);
    Ok(u)
}

async fn check<R: Runtime>(app: &AppHandle<R>, state: &AgentState) -> Result<Option<Update>> {
    let creds = state
        .credentials()
        .ok_or_else(|| anyhow!("not registered"))?;
    let current = app.package_info().version.to_string();
    let updater = app
        .updater_builder()
        .endpoints(vec![endpoint(&creds.api_url, &current)?])?
        .header("Authorization", format!("Bearer {}", creds.token))?
        .build()?;
    Ok(updater.check().await?)
}

/// Whether the API marked this update as forced (install without asking).
fn is_forced(u: &Update) -> bool {
    u.raw_json.get("force").and_then(serde_json::Value::as_bool) == Some(true)
}

/// Checks every 10 minutes (or when the heartbeat says a forced update waits); a new (or
/// un-snoozed) update opens the window with the popup, a forced one installs at once.
pub async fn update_loop<R: Runtime>(
    app: AppHandle<R>,
    state: Arc<AgentState>,
    updates: Arc<Updates>,
) {
    tokio::time::sleep(FIRST_CHECK_AFTER).await;
    loop {
        crate::sync::wait_registered(&state).await;
        match check(&app, &state).await {
            Ok(Some(update)) if is_forced(&update) => {
                state.wait_no_shutdown().await;
                *lock(&updates.pending) = Some(update);
                if let Err(e) = install(&app, &state, &updates).await {
                    eprintln!("forced update failed: {e:#}");
                }
            }
            Ok(Some(update)) => {
                let show = !updates.is_snoozed(&update.version);
                let details = info(&update);
                *lock(&updates.pending) = Some(update);
                if show {
                    let _ = app.emit(UPDATE_EVENT, &details);
                    crate::tray::show_main(&app);
                }
            }
            Ok(None) => *lock(&updates.pending) = None,
            Err(e) => eprintln!("update check failed: {e:#}"),
        }
        tokio::select! {
            _ = tokio::time::sleep(CHECK_EVERY) => {}
            _ = state.update_check.notified() => {}
        }
    }
}

/// Downloads, verifies and runs the installer. On Windows the installer closes this app and
/// starts the new version when it finishes.
pub async fn install<R: Runtime>(
    app: &AppHandle<R>,
    state: &AgentState,
    updates: &Updates,
) -> Result<()> {
    let update = updates
        .take()
        .ok_or_else(|| anyhow!("no update is waiting"))?;
    // Best effort: without it the update still installs, the site may just alert offline.
    if let Err(e) = crate::sync::announce_update(state).await {
        eprintln!("could not announce the update: {e:#}");
    }
    update
        .download_and_install(|_, _| {}, || {})
        .await
        .context("could not install the update")?;
    app.restart();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn endpoint_carries_the_current_version() {
        let u = endpoint("https://oneping.example/", "0.1.3").expect("valid");
        assert_eq!(
            u.as_str(),
            "https://oneping.example/api/agent/update?current=0.1.3"
        );
    }
}
