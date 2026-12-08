pub mod db;
pub mod model;
pub mod pinger;
pub mod state;
pub mod sync;
mod tray;

use std::sync::Arc;

use tauri::{Manager, WindowEvent};
use tauri_plugin_autostart::ManagerExt;

use crate::db::Db;
use crate::state::{AgentState, StatusView};

/// Default API URL shown on the first-run screen. Override at build time with NETWATCH_API_URL.
pub const DEFAULT_API_URL: &str = match option_env!("NETWATCH_API_URL") {
    Some(url) => url,
    None => "http://localhost:8787",
};

type AppState<'a> = tauri::State<'a, Arc<AgentState>>;

#[tauri::command]
fn get_status(state: AppState<'_>) -> StatusView {
    state.status()
}

#[tauri::command]
fn default_api_url() -> &'static str {
    DEFAULT_API_URL
}

#[tauri::command]
async fn register(
    state: AppState<'_>,
    api_url: String,
    install_key: String,
) -> Result<StatusView, String> {
    let state = state.inner().clone();
    sync::register(&state, &api_url, &install_key)
        .await
        .map_err(|e| format!("{e:#}"))?;
    Ok(state.status())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let result = tauri::Builder::default()
        // Must be first: a second launch focuses the running agent instead of starting another.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            tray::show_main(app);
        }))
        .plugin(
            tauri_plugin_autostart::Builder::new()
                .arg("--minimized")
                .build(),
        )
        .invoke_handler(tauri::generate_handler![
            get_status,
            default_api_url,
            register
        ])
        .on_window_event(|window, event| {
            // Closing the window keeps the agent running in the tray.
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            let db = Db::open(&data_dir.join("agent.db"))?;
            let state = Arc::new(AgentState::new(db)?);
            app.manage(state.clone());

            tray::create(app.handle(), state.clone())?;
            tauri::async_runtime::spawn(sync::run_loops(state));

            // Register for start-up on boot (release builds only, so dev runs don't).
            if !cfg!(debug_assertions) {
                let autolaunch = app.autolaunch();
                if !autolaunch.is_enabled().unwrap_or(false)
                    && let Err(e) = autolaunch.enable()
                {
                    eprintln!("could not enable autostart: {e}");
                }
            }

            let minimized = std::env::args().any(|a| a == "--minimized");
            if !minimized {
                tray::show_main(app.handle());
            }
            Ok(())
        })
        .run(tauri::generate_context!());
    if let Err(err) = result {
        eprintln!("error while running NetWatch agent: {err}");
        std::process::exit(1);
    }
}
