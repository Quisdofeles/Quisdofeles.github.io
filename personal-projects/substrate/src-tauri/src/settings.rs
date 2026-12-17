//! User settings, saved as JSON in %APPDATA%\io.github.quisdofeles.substrate\settings.json.
//! A future settings panel will read and write the same file through commands.

use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

/// What to do when a fullscreen app or game is running.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum FullscreenPause {
    /// Pause every monitor (no GPU use at all while gaming).
    AllMonitors,
    /// Pause only the monitor(s) covered by the fullscreen app.
    ThatMonitor,
    /// Keep rendering.
    Never,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    /// Paused by the user from the tray.
    pub paused: bool,
    pub fullscreen_pause: FullscreenPause,
    /// Set once the first-run defaults (start with Windows) have been applied.
    pub first_run_done: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            paused: false,
            fullscreen_pause: FullscreenPause::AllMonitors,
            first_run_done: false,
        }
    }
}

fn path(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join("settings.json"))
}

pub fn load(app: &AppHandle) -> Settings {
    path(app)
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

pub fn save(app: &AppHandle, settings: &Settings) {
    if let Some(p) = path(app) {
        if let Some(dir) = p.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        if let Ok(json) = serde_json::to_string_pretty(settings) {
            let _ = std::fs::write(p, json);
        }
    }
}
