pub mod db;
pub mod model;
pub mod pinger;
mod restart;
pub mod scan;
mod shutdown;
pub mod state;
pub mod sync;
mod tray;
pub mod update;

use std::sync::Arc;

use tauri::{Manager, WindowEvent};
use tauri_plugin_autostart::ManagerExt;

use crate::db::Db;
use crate::state::{AgentState, StatusView};
use crate::update::{UpdateInfo, Updates};

/// Default API URL shown on the first-run screen. Override at build time with NETWATCH_API_URL.
pub const DEFAULT_API_URL: &str = match option_env!("NETWATCH_API_URL") {
    Some(url) => url,
    None => "http://localhost:8787",
};

type AppState<'a> = tauri::State<'a, Arc<AgentState>>;
type UpdateState<'a> = tauri::State<'a, Arc<Updates>>;

/// The approved update waiting for the PC user, if any.
#[tauri::command]
fn get_update(updates: UpdateState<'_>) -> Option<UpdateInfo> {
    updates.pending()
}

/// "Later": hide the popup for a few hours.
#[tauri::command]
fn snooze_update(updates: UpdateState<'_>) {
    updates.snooze();
}

/// "Install now": on success the app restarts into the new version and never returns.
#[tauri::command]
async fn install_update(
    app: tauri::AppHandle,
    state: AppState<'_>,
    updates: UpdateState<'_>,
) -> Result<(), String> {
    let state = state.inner().clone();
    let updates = updates.inner().clone();
    update::install(&app, &state, &updates)
        .await
        .map_err(|e| format!("{e:#}"))
}

/// "Cancel" on the shutdown countdown: the PC stays on until the next day's time.
#[tauri::command]
fn cancel_shutdown(state: AppState<'_>) {
    state.cancel_shutdown();
}

#[tauri::command]
fn get_status(state: AppState<'_>) -> StatusView {
    state.status()
}

/// Device DOWN/UP events of the last 7 days, newest first.
#[tauri::command]
fn get_log(state: AppState<'_>) -> Vec<model::LogEntry> {
    state.event_log(model::now_ms())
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
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            get_status,
            get_log,
            default_api_url,
            register,
            get_update,
            snooze_update,
            install_update,
            cancel_shutdown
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
            let updates = Arc::new(Updates::default());
            app.manage(updates.clone());
            tauri::async_runtime::spawn(update::update_loop(
                app.handle().clone(),
                state.clone(),
                updates,
            ));
            tauri::async_runtime::spawn(restart::restart_loop(app.handle().clone(), state.clone()));
            tauri::async_runtime::spawn(shutdown::shutdown_loop(
                app.handle().clone(),
                state.clone(),
            ));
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

            // Not `||` first: the marker must go away in every case.
            let hidden = restart::take_hidden(&data_dir);
            let minimized = hidden || std::env::args().any(|a| a == "--minimized");
            if !minimized {
                tray::show_main(app.handle());
            }
            Ok(())
        })
        .run(tauri::generate_context!());
    if let Err(err) = result {
        eprintln!("error while running OnePing agent: {err}");
        std::process::exit(1);
    }
}
