//! Now playing: whatever Windows' media overlay shows (Spotify, a browser tab, any app that
//! reports to the system media controls), polled once a second and broadcast as
//! `substrate:now_playing`. Only runs while a wallpaper shows the now_playing module and
//! isn't paused. The module's ./prev ./play ./next go through `media_control`.

use crate::AppState;
use serde::Serialize;
use std::collections::HashMap;
use std::sync::atomic::Ordering;
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
use windows::Media::Control::{
    GlobalSystemMediaTransportControlsSession as Session,
    GlobalSystemMediaTransportControlsSessionManager as Manager_,
    GlobalSystemMediaTransportControlsSessionPlaybackStatus as Status,
};

#[derive(Serialize, Clone, Default, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NowPlaying {
    /// False when nothing is reporting media.
    pub active: bool,
    pub title: String,
    pub artist: String,
    /// Short lowercase app name, e.g. "spotify", "chrome".
    pub app: String,
    /// For a browser: the site playing, from its window title ("youtube", "twitch", ...).
    /// Empty when unknown or not a browser.
    pub site: String,
    pub playing: bool,
    /// Seconds into the track when this was sent (the page keeps counting while playing).
    pub position: f64,
    /// Track length in seconds (0 = unknown, e.g. a live stream).
    pub duration: f64,
}

static WANTED: Mutex<Option<HashMap<String, bool>>> = Mutex::new(None);
static MANAGER: Mutex<Option<Manager_>> = Mutex::new(None);

#[tauri::command]
pub fn set_now_playing_wanted(window: WebviewWindow, wanted: bool) {
    if let Ok(mut w) = WANTED.lock() {
        w.get_or_insert_with(HashMap::new).insert(window.label().to_string(), wanted);
    }
}

fn wanted() -> bool {
    WANTED.lock().map(|w| w.as_ref().map(|m| m.values().any(|&v| v)).unwrap_or(false)).unwrap_or(false)
}

fn manager() -> Option<Manager_> {
    let mut slot = MANAGER.lock().ok()?;
    if slot.is_none() {
        *slot = Manager_::RequestAsync().ok()?.join().ok();
    }
    slot.clone()
}

/// "SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify" → "spotify", "chrome.exe" → "chrome".
fn app_name(id: &str) -> String {
    let tail = id.rsplit('!').next().unwrap_or(id);
    let tail = tail.trim_end_matches(".exe").trim_end_matches(".EXE");
    let tail = tail.rsplit(['.', '\\']).next().unwrap_or(tail);
    let s: String = tail.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '_').collect::<String>().to_lowercase();
    if s.is_empty() || s.chars().all(|c| c.is_ascii_hexdigit()) && s.len() > 10 { "media".into() } else { s }
}

/// Windows FILETIME-style ticks (100 ns since 1601) for "now".
fn now_ticks() -> i64 {
    let unix = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default();
    (unix.as_nanos() / 100) as i64 + 116_444_736_000_000_000
}

fn read(s: &Session) -> Option<NowPlaying> {
    let props = s.TryGetMediaPropertiesAsync().ok()?.join().ok()?;
    let info = s.GetPlaybackInfo().ok()?;
    let playing = info.PlaybackStatus().ok() == Some(Status::Playing);
    let tl = s.GetTimelineProperties().ok()?;
    let secs = |d: windows::Foundation::TimeSpan| d.Duration as f64 / 10_000_000.0;
    let mut position = tl.Position().map(secs).unwrap_or(0.0);
    let duration = tl.EndTime().map(secs).unwrap_or(0.0) - tl.StartTime().map(secs).unwrap_or(0.0);
    // Apps update the position only now and then: add the time since their last update.
    if playing {
        if let Ok(at) = tl.LastUpdatedTime() {
            let behind = (now_ticks() - at.UniversalTime) as f64 / 10_000_000.0;
            if (0.0..86_400.0).contains(&behind) {
                position += behind;
            }
        }
    }
    if duration > 0.0 {
        position = position.clamp(0.0, duration);
    }
    Some(NowPlaying {
        active: true,
        title: props.Title().map(|t| t.to_string()).unwrap_or_default(),
        artist: props.Artist().map(|t| t.to_string()).unwrap_or_default(),
        app: s.SourceAppUserModelId().map(|t| app_name(&t.to_string())).unwrap_or_else(|_| "media".into()),
        site: String::new(),
        playing,
        position,
        duration: duration.max(0.0),
    })
}

const BROWSERS: &[&str] = &["chrome", "msedge", "firefox", "brave", "opera", "vivaldi", "arc", "edge"];
/// Window-title fragments → site id, most specific first.
const SITES: &[(&str, &str)] = &[
    ("youtube music", "youtubemusic"),
    ("youtube", "youtube"),
    ("twitch", "twitch"),
    ("spotify", "spotify"),
    ("soundcloud", "soundcloud"),
    ("netflix", "netflix"),
    ("apple music", "applemusic"),
    ("tidal", "tidal"),
    ("deezer", "deezer"),
    ("bandcamp", "bandcamp"),
    ("pandora", "pandora"),
    ("crunchyroll", "crunchyroll"),
    ("kick", "kick"),
    ("plex", "plex"),
    ("audible", "audible"),
];

fn site_in(title: &str) -> Option<&'static str> {
    let t = title.to_lowercase();
    // Browser titles end "<page> - <site> - <browser>": look at the part after the page.
    let tail = t.split(" - ").skip(1).collect::<Vec<_>>().join(" - ");
    let hay = if tail.is_empty() { t.as_str() } else { tail.as_str() };
    SITES.iter().find(|(k, _)| hay.contains(k)).map(|(_, v)| *v)
}

/// Titles of all visible top-level windows.
fn window_titles() -> Vec<String> {
    use windows_sys::Win32::Foundation::{BOOL, HWND, LPARAM};
    use windows_sys::Win32::UI::WindowsAndMessaging::{EnumWindows, GetWindowTextW, IsWindowVisible};
    unsafe extern "system" fn each(h: HWND, l: LPARAM) -> BOOL {
        let out = &mut *(l as *mut Vec<String>);
        if IsWindowVisible(h) != 0 {
            let mut buf = [0u16; 512];
            let n = GetWindowTextW(h, buf.as_mut_ptr(), buf.len() as i32);
            if n > 0 {
                out.push(String::from_utf16_lossy(&buf[..n as usize]));
            }
        }
        1
    }
    let mut out: Vec<String> = Vec::new();
    unsafe { EnumWindows(Some(each), &mut out as *mut _ as LPARAM) };
    out
}

/// Which site a browser is playing: the window showing this title, else any window on a known site.
fn browser_site(media_title: &str) -> String {
    let titles = window_titles();
    let key: String = media_title.to_lowercase().chars().take(24).collect();
    if !key.trim().is_empty() {
        if let Some(s) = titles.iter().filter(|t| t.to_lowercase().contains(&key)).find_map(|t| site_in(t)) {
            return s.into();
        }
    }
    titles.iter().find_map(|t| site_in(t)).unwrap_or("").into()
}

fn current() -> NowPlaying {
    manager()
        .and_then(|m| m.GetCurrentSession().ok())
        .and_then(|s| read(&s))
        .map(|mut n| {
            if BROWSERS.contains(&n.app.as_str()) {
                n.site = browser_site(&n.title);
            }
            n
        })
        .unwrap_or_default()
}

/// The module's buttons: "toggle" (play/pause), "next", "prev".
#[tauri::command]
pub fn media_control(action: String) -> bool {
    let Some(s) = manager().and_then(|m| m.GetCurrentSession().ok()) else { return false };
    let op = match action.as_str() {
        "toggle" => s.TryTogglePlayPauseAsync(),
        "next" => s.TrySkipNextAsync(),
        "prev" => s.TrySkipPreviousAsync(),
        _ => return false,
    };
    op.ok().and_then(|o| o.join().ok()).unwrap_or(false)
}

pub fn spawn(app: AppHandle) {
    std::thread::Builder::new()
        .name("substrate-nowplaying".into())
        .spawn(move || {
            let _ = unsafe {
                windows::Win32::System::Com::CoInitializeEx(None, windows::Win32::System::Com::COINIT_MULTITHREADED)
            };
            let mut last: Option<NowPlaying> = None;
            let mut quiet = 0u32;
            loop {
                std::thread::sleep(Duration::from_secs(1));
                let paused = app.state::<AppState>().all_paused.load(Ordering::SeqCst);
                if !wanted() || paused {
                    last = None;
                    continue;
                }
                let now = current();
                // Send on any change, and every few seconds anyway so the position stays true.
                quiet += 1;
                if last.as_ref() != Some(&now) || quiet >= 5 {
                    quiet = 0;
                    let _ = app.emit("substrate:now_playing", now.clone());
                    last = Some(now);
                }
            }
        })
        .expect("failed to start now playing thread");
}
