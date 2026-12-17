//! The wallpaper manager: one window per monitor, kept attached behind the desktop icons.
//!
//! A single background thread wakes once a second (or when poked) and checks:
//! - Did the monitors change (plugged/unplugged, resolution, arrangement, wake from sleep)?
//! - Did Explorer restart (Progman replaced, our windows destroyed or detached)?
//! - Is a fullscreen app running (auto-pause)?
//! Each check is a handful of cheap Win32 calls, so idle cost is negligible.

use crate::desktop::{self, Host, Hwnd};
use crate::settings::FullscreenPause;
use crate::AppState;
use std::sync::mpsc::{Receiver, RecvTimeoutError};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};
use windows_sys::Win32::Foundation::RECT;

pub enum Command {
    /// Settings changed: recompute pause state now.
    Refresh,
    /// Tear everything down (app is quitting).
    Shutdown,
}

struct Wall {
    label: String,
    hwnd: Hwnd,
    paused: Option<bool>,
}

struct WallManager {
    app: AppHandle,
    host: Option<Host>,
    monitors: Vec<RECT>,
    walls: Vec<Wall>,
    generation: u32,
}

pub fn spawn(app: AppHandle, rx: Receiver<Command>) {
    std::thread::Builder::new()
        .name("substrate-wallpaper".into())
        .spawn(move || {
            let mut m = WallManager { app, host: None, monitors: Vec::new(), walls: Vec::new(), generation: 0 };
            loop {
                match rx.recv_timeout(Duration::from_millis(1000)) {
                    Ok(Command::Shutdown) | Err(RecvTimeoutError::Disconnected) => {
                        m.teardown();
                        break;
                    }
                    Ok(Command::Refresh) | Err(RecvTimeoutError::Timeout) => m.tick(),
                }
            }
        })
        .expect("failed to start wallpaper thread");
}

impl WallManager {
    fn tick(&mut self) {
        let monitors = desktop::monitors();
        if let Some(reason) = self.needs_rebuild(&monitors) {
            eprintln!("[substrate] rebuilding wallpaper windows: {reason}");
            self.rebuild(monitors);
        }
        if let Some(host) = self.host {
            for w in &self.walls {
                desktop::ensure_below_icons(w.hwnd, &host);
            }
        }
        self.update_pause();
    }

    fn needs_rebuild(&self, monitors: &[RECT]) -> Option<&'static str> {
        let Some(host) = self.host else { return Some("no desktop host yet") };
        if !desktop::rects_equal(monitors, &self.monitors) {
            return Some("monitors changed");
        }
        if desktop::progman() != host.progman || !desktop::is_window(host.parent) {
            return Some("Explorer restarted");
        }
        if self.walls.len() != monitors.len() {
            return Some("window count mismatch");
        }
        if self.walls.iter().any(|w| !desktop::is_window(w.hwnd)) {
            return Some("a wallpaper window was destroyed");
        }
        if self.walls.iter().any(|w| desktop::parent_of(w.hwnd) != host.parent) {
            return Some("a wallpaper window was detached");
        }
        None
    }

    fn teardown(&mut self) {
        for w in self.walls.drain(..) {
            if let Some(win) = self.app.get_webview_window(&w.label) {
                let _ = win.destroy();
            }
        }
        if let Ok(mut map) = self.app.state::<AppState>().paused.lock() {
            map.clear();
        }
        self.host = None;
    }

    fn rebuild(&mut self, monitors: Vec<RECT>) {
        self.teardown();
        self.monitors = monitors.clone();
        let Some(host) = desktop::find_host() else { return }; // Explorer not ready; retry next tick.
        self.generation += 1;

        for (i, rect) in monitors.iter().enumerate() {
            let label = format!("wall-{}-{}", self.generation, i);
            let built = WebviewWindowBuilder::new(
                &self.app,
                &label,
                WebviewUrl::App(format!("index.html?monitor={i}").into()),
            )
            .title("Substrate:.")
            .decorations(false)
            .resizable(false)
            .skip_taskbar(true)
            .focused(false)
            .shadow(false)
            .visible(false)
            .background_color(tauri::window::Color(0, 0, 0, 255))
            .build();
            let Ok(win) = built else { continue };
            let Ok(hwnd) = win.hwnd() else { continue };
            let hwnd = hwnd.0 as Hwnd;
            desktop::attach(hwnd, &host, *rect);
            let _ = win.show();
            desktop::place(hwnd, &host, *rect); // re-assert position/Z-order after show
            self.walls.push(Wall { label, hwnd, paused: None });
        }
        self.host = Some(host);
    }

    fn update_pause(&mut self) {
        let state = self.app.state::<AppState>();
        let settings = state.settings.lock().map(|s| s.clone()).unwrap_or_default();

        let per_monitor: Vec<bool> = if settings.paused {
            vec![true; self.walls.len()]
        } else {
            match settings.fullscreen_pause {
                FullscreenPause::Never => vec![false; self.walls.len()],
                mode => {
                    let hit = desktop::fullscreen_monitors(&self.monitors);
                    if mode == FullscreenPause::AllMonitors && hit.iter().any(|&b| b) {
                        vec![true; self.walls.len()]
                    } else {
                        hit
                    }
                }
            }
        };

        for (wall, &paused) in self.walls.iter_mut().zip(per_monitor.iter()) {
            if wall.paused != Some(paused) {
                wall.paused = Some(paused);
                eprintln!("[substrate] {} paused={paused}", wall.label);
                if let Ok(mut map) = state.paused.lock() {
                    map.insert(wall.label.clone(), paused);
                }
                let _ = self.app.emit_to(wall.label.as_str(), "substrate:paused", paused);
            }
        }
    }
}
