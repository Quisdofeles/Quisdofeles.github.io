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
    /// For a browser: the site playing ("youtube", "spotify", ...), from the title of the tab
    /// playing it (any tab, not just the one on screen). Empty when unknown or not a browser.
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

/// Visible top-level windows: (handle, title, class).
fn windows() -> Vec<(isize, String, String)> {
    use windows_sys::Win32::Foundation::{BOOL, HWND, LPARAM};
    use windows_sys::Win32::UI::WindowsAndMessaging::{EnumWindows, GetClassNameW, GetWindowTextW, IsWindowVisible};
    unsafe extern "system" fn each(h: HWND, l: LPARAM) -> BOOL {
        let out = &mut *(l as *mut Vec<(isize, String, String)>);
        if IsWindowVisible(h) != 0 {
            let mut buf = [0u16; 512];
            let n = GetWindowTextW(h, buf.as_mut_ptr(), buf.len() as i32);
            if n > 0 {
                let mut cls = [0u16; 128];
                let c = GetClassNameW(h, cls.as_mut_ptr(), cls.len() as i32);
                out.push((h as isize, String::from_utf16_lossy(&buf[..n as usize]), String::from_utf16_lossy(&cls[..c.max(0) as usize])));
            }
        }
        1
    }
    let mut out = Vec::new();
    unsafe { EnumWindows(Some(each), &mut out as *mut _ as LPARAM) };
    out
}

/// Browser main windows: Chromium-based (Chrome, Edge, Brave, Opera, Vivaldi, Arc) and Firefox.
const BROWSER_CLASSES: &[&str] = &["Chrome_WidgetWin_1", "MozillaWindowClass"];

/// Every tab title in a browser window, through UI Automation (the tab strip, not the page:
/// the walk never goes into a document, so pages don't get their accessibility switched on).
fn tab_titles(uia: &windows::Win32::UI::Accessibility::IUIAutomation, hwnd: isize) -> Vec<String> {
    use windows::Win32::UI::Accessibility::{UIA_DocumentControlTypeId, UIA_TabItemControlTypeId};
    let mut out = Vec::new();
    unsafe {
        let Ok(root) = uia.ElementFromHandle(windows::Win32::Foundation::HWND(hwnd as *mut _)) else { return out };
        let Ok(walker) = uia.ControlViewWalker() else { return out };
        // Breadth-first, a few levels deep, with a cap on how many elements are looked at.
        let mut level = vec![root];
        let mut seen = 0;
        for _ in 0..12 {
            let mut next = Vec::new();
            for el in &level {
                let mut child = walker.GetFirstChildElement(el).ok();
                while let Some(c) = child {
                    seen += 1;
                    match c.CurrentControlType() {
                        Ok(t) if t == UIA_TabItemControlTypeId => {
                            if let Ok(name) = c.CurrentName() {
                                out.push(name.to_string());
                            }
                        }
                        Ok(t) if t == UIA_DocumentControlTypeId => {}
                        _ => next.push(c.clone()),
                    }
                    child = walker.GetNextSiblingElement(&c).ok();
                }
            }
            if next.is_empty() || seen > 600 {
                break;
            }
            level = next;
        }
    }
    out
}

/// The site of the tab playing this track. A tab title names its site ("Video - YouTube"),
/// except Spotify's web player, whose tab reads "Song • Artist".
fn site_of_tabs(tabs: &[String], title: &str, artist: &str) -> Option<&'static str> {
    let key: String = title.to_lowercase().chars().take(24).collect();
    let lower: Vec<String> = tabs.iter().map(|t| t.to_lowercase()).collect();
    let mut playing: Vec<String> = if key.trim().is_empty() { Vec::new() } else { lower.iter().filter(|t| t.contains(&key)).cloned().collect() };
    // No tab shows the title (a stream named differently): Chromium marks the tab making
    // sound "- Audio playing".
    if playing.is_empty() {
        playing = lower.into_iter().filter(|t| t.contains("audio playing")).collect();
    }
    if let Some(s) = playing.iter().find_map(|t| site_in(t)) {
        return Some(s);
    }
    let a = artist.to_lowercase();
    playing.iter().any(|t| t.contains(" • ") && (a.is_empty() || t.contains(a.split(',').next().unwrap_or("").trim()))).then_some("spotify")
}

/// Last answer, by track: tabs are only read again when the track changes (or, when nothing
/// was found, every 10 s), so the browser isn't asked every second.
static SITE_CACHE: Mutex<Option<(String, String, std::time::Instant)>> = Mutex::new(None);

/// Which site a browser is playing.
fn browser_site(media_title: &str, artist: &str) -> String {
    let track = format!("{media_title}\u{1}{artist}");
    if let Ok(c) = SITE_CACHE.lock() {
        if let Some((t, site, at)) = c.as_ref() {
            if *t == track && (!site.is_empty() || at.elapsed() < Duration::from_secs(10)) {
                return site.clone();
            }
        }
    }
    let wins = windows();
    let mut site: Option<&'static str> = None;
    // Every tab of every browser window.
    let uia: Option<windows::Win32::UI::Accessibility::IUIAutomation> = unsafe {
        windows::Win32::System::Com::CoCreateInstance(&windows::Win32::UI::Accessibility::CUIAutomation, None, windows::Win32::System::Com::CLSCTX_INPROC_SERVER).ok()
    };
    if let Some(uia) = &uia {
        for (h, _, class) in wins.iter().filter(|(_, _, c)| BROWSER_CLASSES.contains(&c.as_str())) {
            let _ = class;
            if let Some(s) = site_of_tabs(&tab_titles(uia, *h), media_title, artist) {
                site = Some(s);
                break;
            }
        }
    }
    // Fallback: the window titles (the tab on screen in each window).
    let titles: Vec<String> = wins.into_iter().map(|(_, t, _)| t).collect();
    let site = site.or_else(|| site_of_tabs(&titles, media_title, artist)).unwrap_or("").to_string();
    if let Ok(mut c) = SITE_CACHE.lock() {
        *c = Some((track, site.clone(), std::time::Instant::now()));
    }
    site
}

fn current() -> NowPlaying {
    manager()
        .and_then(|m| m.GetCurrentSession().ok())
        .and_then(|s| read(&s))
        .map(|mut n| {
            if BROWSERS.contains(&n.app.as_str()) {
                n.site = browser_site(&n.title, &n.artist);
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

#[cfg(test)]
mod tests {
    use super::site_of_tabs;
    #[test]
    fn sites_from_tabs() {
        let tabs = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        // Spotify's web player in a background tab (real Chrome tab names).
        let t = tabs(&["I'll Do It - Slowed • deprezz - Audio playing", "Substrate:. roadmap - Claude - High memory usage - 1.1 GB"]);
        assert_eq!(site_of_tabs(&t, "I'll Do It - Slowed", "deprezz"), Some("spotify"));
        // YouTube behind another tab.
        let t = tabs(&["Inbox - Gmail", "Lofi beats to study to - YouTube - Audio playing"]);
        assert_eq!(site_of_tabs(&t, "Lofi beats to study to", "Lofi Girl"), Some("youtube"));
        // A Twitch stream whose media title isn't in the tab: the audio marker finds it.
        let t = tabs(&["somechannel - Twitch - Audio playing", "Docs"]);
        assert_eq!(site_of_tabs(&t, "Just Chatting", "somechannel"), Some("twitch"));
        // Nothing to go on.
        assert_eq!(site_of_tabs(&tabs(&["Docs"]), "Song", "Artist"), None);
    }
}
