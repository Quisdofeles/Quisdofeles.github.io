//! The wallpaper manager: wallpaper windows kept attached behind the desktop icons.
//!
//! Per-monitor mode: one window per monitor. Span mode: one window covering all monitors.
//!
//! A single background thread wakes once a second (or when poked) and checks:
//! - Did the monitors change (plugged/unplugged, resolution, arrangement, wake from sleep)?
//! - Did Explorer restart (Progman replaced, our windows destroyed or detached)?
//! - Is a fullscreen app running (auto-pause)?
//! Each check is a handful of cheap Win32 calls, so idle cost is negligible.

use crate::desktop::{self, Host, Hwnd, Monitor};
use crate::settings::FullscreenPause;
use crate::AppState;
use serde::Serialize;
use std::sync::mpsc::{Receiver, RecvTimeoutError};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};
use windows_sys::Win32::Foundation::RECT;

pub enum Command {
    /// Settings changed: recompute pause state (and rebuild if span mode flipped).
    Refresh,
    /// Toggle "front mode": wallpapers float above all windows, or go back behind.
    ToggleFront,
    /// Tear everything down (app is quitting).
    Shutdown,
}

/// What a wallpaper page needs to know about itself (sent on `wallpaper_ready`).
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WallInfo {
    pub span: bool,
    pub paused: bool,
    pub front: bool,
    /// Monitors covered by this window, in physical pixels relative to the window.
    pub monitors: Vec<MonitorArea>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MonitorArea {
    pub key: String,
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

/// Shared with the input-forwarding thread: where each wallpaper window is on screen.
#[derive(Clone, Copy)]
pub struct WallGeometry {
    pub rect: RECT,
    pub hwnd: Hwnd,
}

struct Wall {
    label: String,
    hwnd: Hwnd,
    rect: RECT,
    /// Indexes into `monitors` that this window covers.
    covers: Vec<usize>,
    paused: Option<bool>,
}

struct WallManager {
    app: AppHandle,
    host: Option<Host>,
    monitors: Vec<Monitor>,
    span: bool,
    front: bool,
    walls: Vec<Wall>,
    generation: u32,
}

pub fn spawn(app: AppHandle, rx: Receiver<Command>) {
    std::thread::Builder::new()
        .name("substrate-wallpaper".into())
        .spawn(move || {
            let mut m = WallManager {
                app,
                host: None,
                monitors: Vec::new(),
                span: false,
                front: false,
                walls: Vec::new(),
                generation: 0,
            };
            loop {
                match rx.recv_timeout(Duration::from_millis(1000)) {
                    Ok(Command::Shutdown) | Err(RecvTimeoutError::Disconnected) => {
                        m.teardown();
                        break;
                    }
                    Ok(Command::ToggleFront) => {
                        m.set_front(!m.front);
                        m.tick();
                    }
                    Ok(Command::Refresh) | Err(RecvTimeoutError::Timeout) => m.tick(),
                }
            }
        })
        .expect("failed to start wallpaper thread");
}

fn same_monitors(a: &[Monitor], b: &[Monitor]) -> bool {
    // Work areas too: showing/hiding or moving the taskbar re-lays out the frame.
    let ra: Vec<RECT> = a.iter().flat_map(|m| [m.rect, m.work]).collect();
    let rb: Vec<RECT> = b.iter().flat_map(|m| [m.rect, m.work]).collect();
    desktop::rects_equal(&ra, &rb) && a.iter().zip(b).all(|(x, y)| x.key == y.key)
}

impl WallManager {
    fn state(&self) -> tauri::State<'_, AppState> {
        self.app.state::<AppState>()
    }

    fn tick(&mut self) {
        let monitors = desktop::monitors();
        let span = self.state().settings.lock().map(|s| s.span).unwrap_or(false);
        if let Some(reason) = self.needs_rebuild(&monitors, span) {
            eprintln!("[substrate] rebuilding wallpaper windows: {reason}");
            self.rebuild(monitors, span);
        }
        if let (Some(host), false) = (self.host, self.front) {
            for w in &self.walls {
                desktop::ensure_below_icons(w.hwnd, &host);
            }
        }
        self.update_pause();
    }

    fn needs_rebuild(&self, monitors: &[Monitor], span: bool) -> Option<&'static str> {
        let Some(host) = self.host else { return Some("no desktop host yet") };
        if !same_monitors(monitors, &self.monitors) {
            return Some("monitors changed");
        }
        if span != self.span {
            return Some("span mode changed");
        }
        if desktop::progman() != host.progman || !desktop::is_window(host.parent) {
            return Some("Explorer restarted");
        }
        let expected = if span { 1 } else { monitors.len() };
        if self.walls.len() != expected {
            return Some("window count mismatch");
        }
        if self.walls.iter().any(|w| !desktop::is_window(w.hwnd)) {
            return Some("a wallpaper window was destroyed");
        }
        if !self.front && self.walls.iter().any(|w| desktop::parent_of(w.hwnd) != host.parent) {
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
        let state = self.state();
        if let Ok(mut map) = state.walls.lock() {
            map.clear();
        }
        if let Ok(mut g) = state.geometry.lock() {
            g.clear();
        }
        self.host = None;
        self.front = false;
    }

    fn rebuild(&mut self, monitors: Vec<Monitor>, span: bool) {
        self.teardown();
        self.monitors = monitors.clone();
        self.span = span;
        let Some(host) = desktop::find_host() else { return }; // Explorer not ready; retry next tick.
        if monitors.is_empty() {
            return;
        }
        self.generation += 1;

        // (window rect, monitors it covers)
        let plan: Vec<(RECT, Vec<usize>)> = if span {
            vec![(desktop::bounds(&monitors), (0..monitors.len()).collect())]
        } else {
            monitors.iter().enumerate().map(|(i, m)| (m.rect, vec![i])).collect()
        };

        let paused_now = self.state().settings.lock().map(|s| s.paused).unwrap_or(false);
        for (i, (rect, covers)) in plan.into_iter().enumerate() {
            let label = format!("wall-{}-{}", self.generation, i);
            let info = WallInfo {
                span,
                paused: paused_now,
                front: false,
                monitors: covers
                    .iter()
                    .map(|&m| {
                        // Lay the frame out in the work area so the taskbar never covers it.
                        let r = monitors[m].work;
                        MonitorArea {
                            key: if span { format!("span:{}", monitors[m].key) } else { monitors[m].key.clone() },
                            x: r.left - rect.left,
                            y: r.top - rect.top,
                            width: r.right - r.left,
                            height: r.bottom - r.top,
                        }
                    })
                    .collect(),
            };
            if let Ok(mut map) = self.state().walls.lock() {
                map.insert(label.clone(), info);
            }

            let built = WebviewWindowBuilder::new(&self.app, &label, WebviewUrl::App("index.html".into()))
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
            desktop::attach(hwnd, &host, rect);
            let _ = win.show();
            desktop::place(hwnd, &host, rect); // re-assert position/Z-order after show
            self.walls.push(Wall { label, hwnd, rect, covers, paused: None });
        }
        if let Ok(mut g) = self.state().geometry.lock() {
            *g = self.walls.iter().map(|w| WallGeometry { rect: w.rect, hwnd: w.hwnd }).collect();
        }
        self.host = Some(host);
    }

    fn set_front(&mut self, front: bool) {
        let Some(host) = self.host else { return };
        if front == self.front {
            return;
        }
        self.front = front;
        for w in &self.walls {
            if front {
                desktop::bring_to_front(w.hwnd, w.rect);
            } else {
                desktop::leave_front(w.hwnd);
                desktop::attach(w.hwnd, &host, w.rect);
            }
        }
        self.state().front.store(front, std::sync::atomic::Ordering::SeqCst);
        if let Ok(mut map) = self.state().walls.lock() {
            for info in map.values_mut() {
                info.front = front;
            }
        }
        let _ = self.app.emit("substrate:front", front);
    }

    fn update_pause(&mut self) {
        let app = self.app.clone();
        let state = app.state::<AppState>();
        let settings = state.settings.lock().map(|s| s.clone()).unwrap_or_default();

        // Pause state per monitor first, then per window (a span window pauses only if
        // every monitor it covers is paused... except "all monitors" mode, which is global).
        let per_monitor: Vec<bool> = if settings.paused {
            vec![true; self.monitors.len()]
        } else if self.front {
            vec![false; self.monitors.len()] // you're looking at it
        } else {
            match settings.fullscreen_pause {
                FullscreenPause::Never => vec![false; self.monitors.len()],
                mode => {
                    let rects: Vec<RECT> = self.monitors.iter().map(|m| m.rect).collect();
                    let hit = desktop::fullscreen_monitors(&rects);
                    if mode == FullscreenPause::AllMonitors && hit.iter().any(|&b| b) {
                        vec![true; self.monitors.len()]
                    } else {
                        hit
                    }
                }
            }
        };

        let mut any_running = false;
        for wall in self.walls.iter_mut() {
            let paused = wall.covers.iter().all(|&i| per_monitor.get(i).copied().unwrap_or(false));
            any_running |= !paused;
            if wall.paused != Some(paused) {
                wall.paused = Some(paused);
                eprintln!("[substrate] {} paused={paused}", wall.label);
                if let Ok(mut map) = state.walls.lock() {
                    if let Some(info) = map.get_mut(&wall.label) {
                        info.paused = paused;
                    }
                }
                let _ = self.app.emit_to(wall.label.as_str(), "substrate:paused", paused);
            }
        }
        state.all_paused.store(!any_running, std::sync::atomic::Ordering::SeqCst);
    }
}
