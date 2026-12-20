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
    /// Pause only when EVERY monitor is covered: while any wallpaper is visible all of them
    /// keep playing, so videos stay in step across screens (user's rule, v0.12.2). Older
    /// files saying "that-monitor" (per-screen pause, v0.12.0) read as this.
    #[serde(alias = "that-monitor")]
    AllCovered,
    /// Keep rendering.
    Never,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    /// Paused by the user from the tray.
    pub paused: bool,
    pub fullscreen_pause: FullscreenPause,
    /// v0.12: the default became AllCovered (screens stay in step; they pause together only
    /// when every one is covered); an older AllMonitors is switched over once.
    /// (Missing in older files = false, so they are switched over.)
    #[serde(default)]
    pub pause_per_monitor: bool,
    /// Set once the first-run defaults (start with Windows) have been applied.
    pub first_run_done: bool,
    /// One wallpaper spanning all monitors instead of one per monitor.
    pub span: bool,
    /// Wallpaper choices, owned by the frontend. Shape:
    /// `{ "monitors": { "<key>": {media, effect, transition, widgets} }, "fit": { "<media>": "fill" } }`
    /// where `<key>` is a monitor name like `\\.\DISPLAY1`, or `span` for span mode.
    pub ui: serde_json::Value,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            paused: false,
            fullscreen_pause: FullscreenPause::AllCovered,
            pause_per_monitor: true,
            first_run_done: false,
            span: false,
            ui: serde_json::json!({ "monitors": {}, "fit": {} }),
        }
    }
}

fn path(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join("settings.json"))
}

pub fn load(app: &AppHandle) -> Settings {
    let mut s: Settings = path(app)
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();
    if !s.pause_per_monitor {
        if s.fullscreen_pause == FullscreenPause::AllMonitors {
            s.fullscreen_pause = FullscreenPause::AllCovered;
        }
        s.pause_per_monitor = true;
        save(app, &s);
    }
    s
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
