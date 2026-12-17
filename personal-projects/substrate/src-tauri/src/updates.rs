//! Self-update through GitHub Releases (tauri-plugin-updater).
//! On Windows the installer runs in "passive" mode (small progress bar, no clicks),
//! closes Substrate, installs the new version and starts it again.

use crate::AppState;
use std::time::Duration;
use tauri::{AppHandle, Manager};
use tauri_plugin_updater::UpdaterExt;

const IDLE_LABEL: &str = "Check for updates";

fn set_label(app: &AppHandle, text: &str) {
    let _ = app.state::<AppState>().update_item.set_text(text);
}

/// `interactive`: started from the tray, so report "up to date" / errors in the menu.
pub fn check(app: AppHandle, interactive: bool) {
    let state = app.state::<AppState>();
    if state.updating.swap(true, std::sync::atomic::Ordering::SeqCst) {
        return; // already checking
    }
    tauri::async_runtime::spawn(async move {
        let result = run(&app, interactive).await;
        app.state::<AppState>().updating.store(false, std::sync::atomic::Ordering::SeqCst);
        let msg = match result {
            Ok(true) => return, // installing; the app restarts
            Ok(false) if interactive => {
                format!("Up to date (v{})", app.package_info().version)
            }
            Err(e) if interactive => {
                eprintln!("update check failed: {e}");
                "Update check failed, try again".to_string()
            }
            _ => return,
        };
        set_label(&app, &msg);
        tokio_sleep(Duration::from_secs(6)).await;
        set_label(&app, IDLE_LABEL);
    });
}

async fn run(app: &AppHandle, interactive: bool) -> Result<bool, tauri_plugin_updater::Error> {
    if interactive {
        set_label(app, "Checking for updates…");
    }
    let Some(update) = app.updater()?.check().await? else {
        return Ok(false);
    };
    set_label(app, &format!("Installing v{}…", update.version));
    update.download_and_install(|_, _| {}, || {}).await?;
    app.restart();
}

async fn tokio_sleep(d: Duration) {
    let _ = tauri::async_runtime::spawn_blocking(move || std::thread::sleep(d)).await;
}

/// Check once shortly after launch (gives the network time to come up after boot).
pub fn check_on_launch(app: AppHandle) {
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(20));
        check(app, false);
    });
}

pub fn idle_label() -> &'static str {
    IDLE_LABEL
}
