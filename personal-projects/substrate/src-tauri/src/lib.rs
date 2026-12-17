//! Substrate:. — a live wallpaper host.
//! Rust side: wallpaper windows behind the desktop icons, tray menu, auto-pause, updates.
//! The visuals live in the web frontend (../src), rendered with WebGL2.

mod desktop;
mod settings;
mod updates;
mod wallpaper;

use settings::{FullscreenPause, Settings};
use std::collections::HashMap;
use std::sync::atomic::AtomicBool;
use std::sync::mpsc::{channel, Sender};
use std::sync::Mutex;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Manager, RunEvent, WebviewWindow, Wry};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};

pub struct AppState {
    pub settings: Mutex<Settings>,
    /// Current pause state per wallpaper window label.
    pub paused: Mutex<HashMap<String, bool>>,
    pub tx: Mutex<Sender<wallpaper::Command>>,
    pub updating: AtomicBool,
    pub update_item: MenuItem<Wry>,
    pause_item: MenuItem<Wry>,
    autostart_item: CheckMenuItem<Wry>,
    mode_items: Vec<(FullscreenPause, CheckMenuItem<Wry>)>,
}

impl AppState {
    fn poke(&self) {
        if let Ok(tx) = self.tx.lock() {
            let _ = tx.send(wallpaper::Command::Refresh);
        }
    }
}

/// Called by each wallpaper page once it is listening; returns its current pause state.
#[tauri::command]
fn wallpaper_ready(window: WebviewWindow, state: tauri::State<AppState>) -> bool {
    let user_paused = state.settings.lock().map(|s| s.paused).unwrap_or(false);
    state.paused.lock().ok().and_then(|m| m.get(window.label()).copied()).unwrap_or(user_paused)
}

fn pause_label(paused: bool) -> &'static str {
    if paused { "Resume" } else { "Pause" }
}

fn sync_menu(app: &AppHandle) {
    let state = app.state::<AppState>();
    let s = state.settings.lock().unwrap().clone();
    let _ = state.pause_item.set_text(pause_label(s.paused));
    for (mode, item) in &state.mode_items {
        let _ = item.set_checked(*mode == s.fullscreen_pause);
    }
    let _ = state.autostart_item.set_checked(app.autolaunch().is_enabled().unwrap_or(false));
    if let Some(tray) = app.tray_by_id("main") {
        let tip = if s.paused { "Substrate:. (paused)" } else { "Substrate:." };
        let _ = tray.set_tooltip(Some(tip));
    }
}

fn update_settings(app: &AppHandle, f: impl FnOnce(&mut Settings)) {
    let state = app.state::<AppState>();
    let snapshot = {
        let mut s = state.settings.lock().unwrap();
        f(&mut s);
        s.clone()
    };
    settings::save(app, &snapshot);
    sync_menu(app);
    state.poke();
}

fn build_tray(app: &tauri::App) -> tauri::Result<()> {
    let handle = app.handle();
    let version = &app.package_info().version;
    let title = MenuItem::with_id(app, "title", format!("Substrate:.  v{version}"), false, None::<&str>)?;
    let pause = MenuItem::with_id(app, "pause", "Pause", true, None::<&str>)?;
    let mode_all = CheckMenuItem::with_id(app, "mode-all", "Pause all monitors", true, false, None::<&str>)?;
    let mode_one = CheckMenuItem::with_id(app, "mode-one", "Pause only that monitor", true, false, None::<&str>)?;
    let mode_never = CheckMenuItem::with_id(app, "mode-never", "Keep running", true, false, None::<&str>)?;
    let modes = Submenu::with_items(app, "When a game is fullscreen", true, &[&mode_all, &mode_one, &mode_never])?;
    let autostart = CheckMenuItem::with_id(app, "autostart", "Start with Windows", true, false, None::<&str>)?;
    let update = MenuItem::with_id(app, "update", updates::idle_label(), true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let sep = || PredefinedMenuItem::separator(app);
    let menu = Menu::with_items(
        app,
        &[&title, &sep()?, &pause, &modes, &sep()?, &autostart, &update, &sep()?, &quit],
    )?;

    let (tx, rx) = channel();
    app.manage(AppState {
        settings: Mutex::new(settings::load(handle)),
        paused: Mutex::new(HashMap::new()),
        tx: Mutex::new(tx),
        updating: AtomicBool::new(false),
        update_item: update,
        pause_item: pause,
        autostart_item: autostart,
        mode_items: vec![
            (FullscreenPause::AllMonitors, mode_all),
            (FullscreenPause::ThatMonitor, mode_one),
            (FullscreenPause::Never, mode_never),
        ],
    });

    TrayIconBuilder::with_id("main")
        .icon(app.default_window_icon().cloned().expect("app icon missing"))
        .tooltip("Substrate:.")
        .menu(&menu)
        .show_menu_on_left_click(true)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "pause" => update_settings(app, |s| s.paused = !s.paused),
            "mode-all" => update_settings(app, |s| s.fullscreen_pause = FullscreenPause::AllMonitors),
            "mode-one" => update_settings(app, |s| s.fullscreen_pause = FullscreenPause::ThatMonitor),
            "mode-never" => update_settings(app, |s| s.fullscreen_pause = FullscreenPause::Never),
            "autostart" => {
                let launcher = app.autolaunch();
                let _ = if launcher.is_enabled().unwrap_or(false) { launcher.disable() } else { launcher.enable() };
                sync_menu(app);
            }
            "update" => updates::check(app.clone(), true),
            "quit" => {
                if let Ok(tx) = app.state::<AppState>().tx.lock() {
                    let _ = tx.send(wallpaper::Command::Shutdown);
                }
                app.exit(0);
            }
            _ => {}
        })
        .build(app)?;

    wallpaper::spawn(handle.clone(), rx);
    Ok(())
}

pub fn run() {
    let app = tauri::Builder::default()
        // Must be first: a second launch just exits instead of stacking wallpapers.
        .plugin(tauri_plugin_single_instance::init(|_, _, _| {}))
        .plugin(tauri_plugin_autostart::init(MacosLauncher::LaunchAgent, None))
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![wallpaper_ready])
        .setup(|app| {
            build_tray(app)?;
            let handle = app.handle().clone();

            // First run of an installed build: turn on "Start with Windows".
            // (Skipped in dev builds so the dev .exe never registers itself.)
            if !cfg!(debug_assertions) {
                let first = !handle.state::<AppState>().settings.lock().unwrap().first_run_done;
                if first {
                    let _ = handle.autolaunch().enable();
                    update_settings(&handle, |s| s.first_run_done = true);
                }
                updates::check_on_launch(handle.clone());
            }
            sync_menu(&handle);
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Substrate");

    app.run(|_app, event| {
        // Wallpaper windows come and go (monitor changes, Explorer restarts);
        // never quit just because none are open. Only "Quit" (exit code set) ends the app.
        if let RunEvent::ExitRequested { code: None, api, .. } = event {
            api.prevent_exit();
        }
    });
}
