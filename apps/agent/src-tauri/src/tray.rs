//! Tray icon (Open / Status / Quit) and window show/hide helpers.

use std::sync::Arc;
use std::time::Duration;

use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, Runtime};

use crate::model::DeviceStatus;
use crate::state::AgentState;

pub fn show_main<R: Runtime>(app: &AppHandle<R>) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

fn status_text(state: &AgentState) -> String {
    let s = state.status();
    if !s.registered {
        return "Status: not registered".into();
    }
    let up = s
        .devices
        .iter()
        .filter(|d| d.status == DeviceStatus::Up)
        .count();
    let down = s
        .devices
        .iter()
        .filter(|d| d.status == DeviceStatus::Down)
        .count();
    let unstable = s
        .devices
        .iter()
        .filter(|d| d.status == DeviceStatus::Unstable)
        .count();
    let api = if s.connection.api_connected {
        "API connected"
    } else {
        "API offline"
    };
    if unstable > 0 {
        return format!("Status: {up} up, {down} down, {unstable} unstable · {api}");
    }
    format!("Status: {up} up, {down} down · {api}")
}

pub fn create<R: Runtime>(app: &AppHandle<R>, state: Arc<AgentState>) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "Open", true, None::<&str>)?;
    let status = MenuItem::with_id(app, "status", status_text(&state), true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &status, &quit])?;

    let mut builder = TrayIconBuilder::with_id("main")
        .tooltip("OnePing Agent")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "open" | "status" => show_main(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    let tray = builder.build(app)?;

    // Keep the Status item and tooltip current.
    tauri::async_runtime::spawn(async move {
        loop {
            let text = status_text(&state);
            let _ = status.set_text(&text);
            let _ = tray.set_tooltip(Some(format!(
                "OnePing Agent\n{}",
                text.trim_start_matches("Status: ")
            )));
            tokio::time::sleep(Duration::from_secs(5)).await;
        }
    });
    Ok(())
}
