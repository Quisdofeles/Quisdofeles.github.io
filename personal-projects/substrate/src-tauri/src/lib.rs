//! Substrate:. — a live wallpaper host.
//! Rust side: wallpaper windows behind the desktop icons, mouse forwarding, tray menu,
//! auto-pause, media library, system metrics, updates.
//! The visuals and on-wallpaper UI live in the web frontend (../src), rendered with WebGL2.

mod app_usage;
mod desktop;
mod foreground;
mod input;
mod media;
mod metrics;
mod sensors;
mod settings;
mod updates;
mod wallpaper;
mod weather;
mod nowplaying;
mod presentation;
mod taskbar;
mod tiles;

use settings::{FullscreenPause, Settings};
use std::collections::HashMap;
use std::sync::atomic::AtomicBool;
use std::sync::mpsc::{channel, Sender};
use std::sync::Mutex;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Emitter, Manager, RunEvent, WebviewWindow, Wry};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};

pub struct AppState {
    pub settings: Mutex<Settings>,
    /// Per wallpaper window label: what its page needs to know.
    pub walls: Mutex<HashMap<String, wallpaper::WallInfo>>,
    /// Where the wallpaper windows are on screen (for mouse forwarding).
    pub geometry: Mutex<Vec<wallpaper::WallGeometry>>,
    /// Per wallpaper window label: does it show widgets that need system metrics?
    pub metrics_wanted: Mutex<HashMap<String, bool>>,
    /// Windows showing an app_usage module (Substrate's own usage is sampled only then).
    pub app_metrics_wanted: Mutex<HashMap<String, bool>>,
    /// Per wallpaper window label: does it show the weather module?
    pub weather_wanted: Mutex<HashMap<String, bool>>,
    pub all_paused: AtomicBool,
    pub front: AtomicBool,
    pub tx: Mutex<Sender<wallpaper::Command>>,
    pub updating: AtomicBool,
    pub update_item: MenuItem<Wry>,
    pause_item: MenuItem<Wry>,
    autostart_item: CheckMenuItem<Wry>,
    ring_item: CheckMenuItem<Wry>,
    mode_items: Vec<(FullscreenPause, CheckMenuItem<Wry>)>,
}

impl AppState {
    fn send(&self, cmd: wallpaper::Command) {
        if let Ok(tx) = self.tx.lock() {
            let _ = tx.send(cmd);
        }
    }
}

// ---------- Commands called by the wallpaper pages ----------

/// Called by each wallpaper page once it is listening; returns its layout and state.
#[tauri::command]
fn wallpaper_ready(window: WebviewWindow, state: tauri::State<AppState>) -> Option<wallpaper::WallInfo> {
    state.walls.lock().ok()?.get(window.label()).cloned()
}

/// The saved wallpaper choices (media/effect/transition/widgets per monitor, fit per media).
#[tauri::command]
fn get_ui_config(state: tauri::State<AppState>) -> serde_json::Value {
    state.settings.lock().map(|s| s.ui.clone()).unwrap_or_default()
}

/// Save one part of the wallpaper choices: `section` is "monitors" or "fit".
#[tauri::command]
fn save_ui_config(app: AppHandle, section: String, key: String, value: serde_json::Value) {
    update_settings(&app, |s| {
        if !s.ui.is_object() {
            s.ui = serde_json::json!({});
        }
        let sec = s.ui.as_object_mut().unwrap().entry(section).or_insert_with(|| serde_json::json!({}));
        if !sec.is_object() {
            *sec = serde_json::json!({});
        }
        // null deletes (e.g. a deleted effect preset).
        if value.is_null() {
            sec.as_object_mut().unwrap().remove(&key);
        } else {
            sec.as_object_mut().unwrap().insert(key, value);
        }
    });
    // Other windows may show the same media (fit changes) — let them refresh.
    let _ = app.emit("substrate:config", ());
}

#[tauri::command]
/// Called by the page: a media set to Stretch spans all monitors, anything else mirrors them.
fn set_span(app: AppHandle, span: bool) {
    update_settings(&app, |s| s.span = span);
}

#[tauri::command]
fn toggle_front(state: tauri::State<AppState>) {
    state.send(wallpaper::Command::ToggleFront);
}

/// The effect mixer brings its own wallpaper window in front of all windows (so it can take
/// typing) and sends it back behind the icons when it closes.
#[tauri::command]
fn set_front(window: WebviewWindow, state: tauri::State<AppState>, front: bool) {
    state.send(wallpaper::Command::SetFront { label: window.label().to_string(), front });
}

/// Module edit mode on this wallpaper window: drags on it go to the page, not to Explorer.
#[tauri::command]
fn set_edit_mode(window: WebviewWindow, on: bool) {
    if let Ok(h) = window.hwnd() {
        input::set_editing(h.0 as desktop::Hwnd, on);
    }
}

/// A 3D scene's camera, live while it's dragged (v0.13): every other wallpaper window follows,
/// so the scene looks the same on every monitor.
#[tauri::command]
fn scene_camera(app: AppHandle, window: WebviewWindow, state: serde_json::Value) {
    for label in app.webview_windows().into_keys() {
        if label != window.label() {
            let _ = app.emit_to(label.as_str(), "substrate:camera", &state);
        }
    }
}

/// A built-in scene's message to its copies on the other monitors (v0.14: the cube's moves, so
/// every screen shows the same cube).
#[tauri::command]
fn scene_event(app: AppHandle, window: WebviewWindow, msg: serde_json::Value) {
    for label in app.webview_windows().into_keys() {
        if label != window.label() {
            let _ = app.emit_to(label.as_str(), "substrate:scene", &msg);
        }
    }
}

#[tauri::command]
fn set_weather_wanted(window: WebviewWindow, state: tauri::State<AppState>, wanted: bool) {
    if let Ok(mut m) = state.weather_wanted.lock() {
        m.insert(window.label().to_string(), wanted);
    }
    if wanted {
        weather::poke();
    }
}

/// The last weather reading (None until the first one arrives).
#[tauri::command]
fn get_weather() -> Option<weather::Weather> {
    weather::latest()
}

#[tauri::command]
fn set_metrics_wanted(window: WebviewWindow, state: tauri::State<AppState>, wanted: bool) {
    if let Ok(mut m) = state.metrics_wanted.lock() {
        m.insert(window.label().to_string(), wanted);
    }
}

/// Page diagnostics (visible when running from a terminal).
#[tauri::command]
fn set_app_metrics_wanted(window: WebviewWindow, state: tauri::State<AppState>, wanted: bool) {
    if let Ok(mut m) = state.app_metrics_wanted.lock() {
        m.insert(window.label().to_string(), wanted);
    }
}

#[tauri::command]
fn log(window: WebviewWindow, msg: String) {
    eprintln!("[page {}] {msg}", window.label());
}

/// One admin prompt, then CPU temperature works from then on.
#[tauri::command]
fn enable_cpu_temp() -> bool {
    let asked = sensors::request_enable();
    if asked {
        sensors::watch_for_enable();
    }
    asked
}

// ---------- Tray ----------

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
    let _ = state.ring_item.set_checked(ring_on(&s));
    if let Some(tray) = app.tray_by_id("main") {
        let tip = if s.paused { "Substrate:. (paused)" } else { "Substrate:." };
        let _ = tray.set_tooltip(Some(tip));
    }
}

/// The light ring around the screen edge (a wallpaper look setting, off by default).
fn ring_on(s: &Settings) -> bool {
    s.ui.get("ring").and_then(|v| v.as_bool()).unwrap_or(false)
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
    state.send(wallpaper::Command::Refresh);
}

fn build_tray(app: &tauri::App) -> tauri::Result<()> {
    let handle = app.handle();
    let version = &app.package_info().version;
    let title = MenuItem::with_id(app, "title", format!("Substrate:.  v{version}"), false, None::<&str>)?;
    let front = MenuItem::with_id(app, "front", "Bring to front  (Ctrl+Alt+Space)", true, None::<&str>)?;
    let pause = MenuItem::with_id(app, "pause", "Pause", true, None::<&str>)?;
    let mode_all = CheckMenuItem::with_id(app, "mode-all", "Pause all monitors", true, false, None::<&str>)?;
    let mode_one = CheckMenuItem::with_id(app, "mode-one", "Pause when every screen is covered", true, false, None::<&str>)?;
    let mode_never = CheckMenuItem::with_id(app, "mode-never", "Keep running", true, false, None::<&str>)?;
    let modes = Submenu::with_items(app, "When a game is fullscreen", true, &[&mode_all, &mode_one, &mode_never])?;
    let ring = CheckMenuItem::with_id(app, "ring", "Light ring around the screen", true, false, None::<&str>)?;
    let folder = MenuItem::with_id(app, "folder", "Open media folder", true, None::<&str>)?;
    let autostart = CheckMenuItem::with_id(app, "autostart", "Start with Windows", true, false, None::<&str>)?;
    let update = MenuItem::with_id(app, "update", updates::idle_label(), true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let sep = || PredefinedMenuItem::separator(app);
    let menu = Menu::with_items(
        app,
        &[
            &title, &sep()?, &front, &pause, &modes, &ring, &folder, &sep()?, &autostart, &update, &sep()?, &quit,
        ],
    )?;

    let (tx, rx) = channel();
    app.manage(AppState {
        settings: Mutex::new(settings::load(handle)),
        walls: Mutex::new(HashMap::new()),
        geometry: Mutex::new(Vec::new()),
        metrics_wanted: Mutex::new(HashMap::new()),
        app_metrics_wanted: Mutex::new(HashMap::new()),
        weather_wanted: Mutex::new(HashMap::new()),
        all_paused: AtomicBool::new(false),
        front: AtomicBool::new(false),
        tx: Mutex::new(tx),
        updating: AtomicBool::new(false),
        update_item: update,
        pause_item: pause,
        autostart_item: autostart,
        ring_item: ring,
        mode_items: vec![
            (FullscreenPause::AllMonitors, mode_all),
            (FullscreenPause::AllCovered, mode_one),
            (FullscreenPause::Never, mode_never),
        ],
    });

    TrayIconBuilder::with_id("main")
        .icon(app.default_window_icon().cloned().expect("app icon missing"))
        .tooltip("Substrate:.")
        .menu(&menu)
        .show_menu_on_left_click(true)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "front" => app.state::<AppState>().send(wallpaper::Command::ToggleFront),
            "pause" => update_settings(app, |s| s.paused = !s.paused),
            "mode-all" => update_settings(app, |s| s.fullscreen_pause = FullscreenPause::AllMonitors),
            "mode-one" => update_settings(app, |s| s.fullscreen_pause = FullscreenPause::AllCovered),
            "mode-never" => update_settings(app, |s| s.fullscreen_pause = FullscreenPause::Never),
            "ring" => {
                update_settings(app, |s| {
                    let on = !ring_on(s);
                    if !s.ui.is_object() {
                        s.ui = serde_json::json!({});
                    }
                    s.ui.as_object_mut().unwrap().insert("ring".into(), serde_json::json!(on));
                });
                let _ = app.emit("substrate:config", ());
            }
            "folder" => {
                let _ = std::process::Command::new("explorer").arg(media::media_dir()).spawn();
            }
            "autostart" => {
                let launcher = app.autolaunch();
                let _ = if launcher.is_enabled().unwrap_or(false) { launcher.disable() } else { launcher.enable() };
                sync_menu(app);
            }
            "update" => updates::check(app.clone(), true),
            "quit" => {
                app.state::<AppState>().send(wallpaper::Command::Shutdown);
                app.exit(0);
            }
            _ => {}
        })
        .build(app)?;

    wallpaper::spawn(handle.clone(), rx);
    input::spawn(handle.clone());
    metrics::spawn(handle.clone());
    weather::spawn(handle.clone());
    nowplaying::spawn(handle.clone());
    taskbar::spawn(handle.clone());
    Ok(())
}

fn register_hotkey(app: &tauri::App) -> tauri::Result<()> {
    use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};
    let hotkey = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::Space);
    app.handle().plugin(
        tauri_plugin_global_shortcut::Builder::new()
            .with_handler(move |app, shortcut, event| {
                if shortcut == &hotkey && event.state() == ShortcutState::Pressed {
                    app.state::<AppState>().send(wallpaper::Command::ToggleFront);
                }
            })
            .build(),
    )?;
    // If another app already owns the combo, keep running without it (tray still works).
    if let Err(e) = app.global_shortcut().register(hotkey) {
        eprintln!("[substrate] hotkey unavailable: {e}");
    }
    Ok(())
}

pub fn run() {
    // Helper modes for CPU temperature (see sensors.rs); these never open windows.
    let args: Vec<String> = std::env::args().collect();
    if args.iter().any(|a| a == "--sensor-host") {
        sensors::run_host();
        return;
    }
    if args.iter().any(|a| a == "--enable-sensors") {
        sensors::run_enable();
        return;
    }
    sensors::mark_main_running();
    let _ = media::media_dir(); // make sure the media folder exists

    let app = tauri::Builder::default()
        // Must be first: a second launch just exits instead of stacking wallpapers.
        .plugin(tauri_plugin_single_instance::init(|_, _, _| {}))
        .plugin(tauri_plugin_autostart::init(MacosLauncher::LaunchAgent, None))
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        // Media files with CORS headers (see media::serve). Served off the UI thread.
        .register_asynchronous_uri_scheme_protocol("media", |_ctx, request, responder| {
            std::thread::spawn(move || responder.respond(media::serve(request)));
        })
        // Map tiles for the built-in Earth, cached on disk (see tiles.rs).
        .register_asynchronous_uri_scheme_protocol("tile", |_ctx, request, responder| {
            std::thread::spawn(move || responder.respond(tiles::serve(request)));
        })
        .invoke_handler(tauri::generate_handler![
            wallpaper_ready,
            log,
            get_ui_config,
            save_ui_config,
            set_span,
            toggle_front,
            set_metrics_wanted,
            set_app_metrics_wanted,
            set_front,
            set_edit_mode,
            scene_camera,
            scene_event,
            set_weather_wanted,
            nowplaying::set_now_playing_wanted,
            nowplaying::media_control,
            get_weather,
            enable_cpu_temp,
            media::list_media,
            media::save_thumb,
            media::add_media,
            media::delete_media,
            media::create_folder,
            media::add_to_folder,
            media::rename_folder,
            media::delete_folder,
            presentation::presentation_video_ended,
            tiles::tile_stats,
            taskbar::set_taskbar_wanted,
            taskbar::get_taskbar,
            taskbar::taskbar_click,
            taskbar::taskbar_open,
            taskbar::taskbar_icon,
            tiles::set_tile_cap,
        ])
        .setup(|app| {
            build_tray(app)?;
            register_hotkey(app)?;
            let handle = app.handle().clone();
            tiles::init(handle.path().app_cache_dir().unwrap_or_else(|_| std::env::temp_dir()).join("tiles"));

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
            presentation::start(handle.clone());
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Substrate");

    app.run(|_app, event| {
        // Wallpaper windows come and go (monitor changes, Explorer restarts, span toggles);
        // never quit just because none are open. Only "Quit" (exit code set) ends the app.
        if let RunEvent::ExitRequested { code: None, api, .. } = event {
            api.prevent_exit();
        }
    });
}
