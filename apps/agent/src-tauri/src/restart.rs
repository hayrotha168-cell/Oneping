//! Restarts the agent when the dashboard asks for it. Device states and queued events are in the
//! local database, so an outage in progress neither alerts again nor loses its start.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use tauri::{AppHandle, Manager, Runtime};

use crate::state::AgentState;

/// Left behind when the window was hidden, so that a restart does not pop it up on the PC.
fn marker(data_dir: &Path) -> PathBuf {
    data_dir.join("restart-hidden")
}

/// True once after a restart that began with a hidden window.
pub fn take_hidden(data_dir: &Path) -> bool {
    std::fs::remove_file(marker(data_dir)).is_ok()
}

pub async fn restart_loop<R: Runtime>(app: AppHandle<R>, state: Arc<AgentState>) {
    state.restart.notified().await;
    state.wait_no_shutdown().await;
    println!("restarting: asked by the dashboard");
    let visible = app
        .get_webview_window("main")
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false);
    if !visible
        && let Ok(dir) = app.path().app_data_dir()
        && let Err(e) = std::fs::write(marker(&dir), "")
    {
        eprintln!("the window may open after the restart: {e}");
    }
    app.restart();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hidden_marker_counts_once() {
        let dir = std::env::temp_dir().join(format!("oneping-restart-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        assert!(!take_hidden(&dir));
        std::fs::write(marker(&dir), "").unwrap();
        assert!(take_hidden(&dir));
        assert!(!take_hidden(&dir));
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
