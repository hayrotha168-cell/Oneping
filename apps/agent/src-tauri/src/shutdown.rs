//! Shuts the PC down at the site's daily time. The API says when (`"shutdown": true` in one
//! heartbeat answer per day); the agent then shows a countdown that anyone at the PC can cancel.

use std::sync::Arc;
use std::time::Duration;

use anyhow::Result;
use tauri::{AppHandle, Manager, Runtime};

use crate::model::now_ms;
use crate::state::AgentState;

const WARNING: Duration = Duration::from_secs(5 * 60);
/// A countdown that ends this late slept with the PC: whoever woke it is using it.
const TOO_LATE_MS: i64 = 60_000;

/// Debug builds may shorten the countdown to test it.
fn warning() -> Duration {
    if cfg!(debug_assertions)
        && let Some(sec) = std::env::var("ONEPING_SHUTDOWN_WARNING_SEC")
            .ok()
            .and_then(|v| v.parse().ok())
    {
        return Duration::from_secs(sec);
    }
    WARNING
}

/// Waits until `deadline`. False when it was cancelled or the PC slept through it.
async fn countdown(state: &AgentState, deadline: i64) -> bool {
    loop {
        if state.shutdown_at() != Some(deadline) {
            return false;
        }
        let left = deadline - now_ms();
        if left <= 0 {
            return -left < TOO_LATE_MS;
        }
        // Short steps, so that the wall clock decides also after sleep mode.
        let step = Duration::from_millis(left.min(1_000).unsigned_abs());
        tokio::select! {
            _ = tokio::time::sleep(step) => {}
            _ = state.shutdown_cancelled.notified() => {}
        }
    }
}

pub async fn shutdown_loop<R: Runtime>(app: AppHandle<R>, state: Arc<AgentState>) {
    loop {
        state.shutdown.notified().await;
        let wait = i64::try_from(warning().as_millis()).unwrap_or(i64::MAX / 2);
        let deadline = now_ms() + wait;
        state.set_shutdown_at(Some(deadline));
        warn_on_top(&app, true);
        crate::tray::show_main(&app);
        let go = countdown(&state, deadline).await;
        warn_on_top(&app, false);
        if go {
            // Best effort: without it the PC still shuts down, the site may just alert offline.
            if let Err(e) = crate::sync::announce_shutdown(&state).await {
                eprintln!("could not announce the shutdown: {e:#}");
            }
            // Cancel may have been clicked while the API was being told.
            if state.shutdown_at() == Some(deadline)
                && let Err(e) = power_off()
            {
                eprintln!("could not shut the PC down: {e:#}");
            }
        }
        state.set_shutdown_at(None);
    }
}

/// Keeps the countdown above the other windows.
fn warn_on_top<R: Runtime>(app: &AppHandle<R>, on: bool) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.set_always_on_top(on);
    }
}

/// Never touches the PC in debug builds.
fn power_off() -> Result<()> {
    if cfg!(debug_assertions) {
        println!("debug build: the PC would shut down now");
        return Ok(());
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // The full path, so that no other shutdown.exe on the PATH can run instead.
        let root = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
        let status = std::process::Command::new(format!(r"{root}\System32\shutdown.exe"))
            .args(["/s", "/f", "/t", "0"])
            .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
            .status()?;
        anyhow::ensure!(status.success(), "shutdown.exe: {status}");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Db;

    fn state() -> AgentState {
        AgentState::new(Db::open_in_memory().unwrap()).unwrap()
    }

    #[tokio::test]
    async fn runs_out_unless_cancelled() {
        let s = state();
        let deadline = now_ms() + 50;
        s.set_shutdown_at(Some(deadline));
        assert!(countdown(&s, deadline).await);

        let deadline = now_ms() + 60_000;
        s.set_shutdown_at(Some(deadline));
        let (go, ()) = tokio::join!(countdown(&s, deadline), async { s.cancel_shutdown() });
        assert!(!go);
        assert_eq!(s.shutdown_at(), None);
    }

    #[tokio::test]
    async fn drops_a_countdown_the_pc_slept_through() {
        let s = state();
        let deadline = now_ms() - 2 * TOO_LATE_MS;
        s.set_shutdown_at(Some(deadline));
        assert!(!countdown(&s, deadline).await);
    }

    #[tokio::test]
    async fn others_wait_for_the_countdown() {
        let s = state();
        s.wait_no_shutdown().await; // nothing planned: returns at once
        s.set_shutdown_at(Some(now_ms() + 60_000));
        let wait = tokio::time::timeout(Duration::from_millis(50), s.wait_no_shutdown());
        assert!(wait.await.is_err());
    }
}
