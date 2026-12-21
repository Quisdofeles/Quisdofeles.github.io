//! The taskbar module (v0.17, user asked): a copy of the real Windows taskbar's apps on the
//! wallpaper, plus Start, Search, the hidden-icons ^ and quick settings. The Windows taskbar
//! stays: this only mirrors it.
//!
//! - The pinned apps and their order (and the network name) come from the real taskbar through
//!   UI Automation, whenever it can be read: an auto-hidden taskbar only while it's up, and
//!   never while a full-screen game covers it (Windows unloads its buttons). What's open, which
//!   app is in front, the volume and the microphone are worked out here from the windows,
//!   Core Audio and the privacy records, so they're right while the taskbar is hidden. Every
//!   ~1.5 s while a wallpaper shows the module; sent as `substrate:taskbar` when it changes.
//! - Its app buttons can't be pressed from outside (no Invoke pattern), so a click here does
//!   what the taskbar does itself: not running → launch (the pinned shortcut when there is
//!   one, else the app's id through shell:AppsFolder); running → bring its window up; already
//!   in front → minimize; several windows → the next one each click.
//! - Start / Search / ^ / quick settings ARE pressed on the real taskbar (Toggle / Invoke), so
//!   they open Windows' own panels; keyboard shortcuts if that fails.
//! - Clicking the wallpaper hands the focus to the desktop, so "in front" means the app that
//!   was in front just before the click (`Fg`, sampled every 100 ms while wanted).
//!
//! - The last reading of the taskbar is saved to taskbar.json in the cache folder (a restart
//!   with the taskbar hidden still has the apps; with no reading ever, the pinned shortcuts).
//!
//! Everything COM runs on one thread of its own (multithreaded apartment, like now_playing),
//! never on the input thread (see CLAUDE.md: that thread must never wait on another window).

use crate::AppState;
use serde::{Deserialize, Serialize};
use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
use windows::core::{BSTR, PCWSTR};
use windows::Win32::UI::Accessibility::*;
use windows_sys::Win32::Foundation::{BOOL, HWND, LPARAM};
use windows_sys::Win32::UI::WindowsAndMessaging as wm;

#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TaskApp {
    /// The taskbar's app id (AppUserModelID or the program's path), stable: icons key on it.
    pub id: String,
    pub name: String,
    pub pinned: bool,
    /// Open windows, as the taskbar counts them.
    pub running: u32,
    /// The app that's in front (or was, right before the desktop took the focus).
    pub active: bool,
}

#[derive(Serialize, Deserialize, Clone, PartialEq, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Taskbar {
    /// False when the Windows taskbar couldn't be read (Explorer restarting, ...).
    pub ok: bool,
    pub apps: Vec<TaskApp>,
    /// Wi-Fi / network name, "offline", or "".
    pub net: String,
    /// "84%", "muted" or "".
    pub volume: String,
    /// The app using the microphone, or "" when none is.
    pub mic: String,
}

static WANTED: Mutex<Option<HashMap<String, bool>>> = Mutex::new(None);
static JOBS: OnceLock<Mutex<Sender<Job>>> = OnceLock::new();
/// Read the taskbar again soon (after a click changed something).
/// The last reading, for a module that appears after it was sent.
static LAST: Mutex<Option<Taskbar>> = Mutex::new(None);
static REFRESH: AtomicBool = AtomicBool::new(false);
type Job = Box<dyn FnOnce() + Send>;

#[tauri::command]
pub fn set_taskbar_wanted(window: WebviewWindow, wanted: bool) {
    if let Ok(mut w) = WANTED.lock() {
        w.get_or_insert_with(HashMap::new).insert(window.label().to_string(), wanted);
    }
}

fn wanted() -> bool {
    WANTED.lock().map(|w| w.as_ref().map(|m| m.values().any(|&v| v)).unwrap_or(false)).unwrap_or(false)
}

/// Run `f` on the taskbar thread and wait for its answer (a few seconds at most).
fn on_thread<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Option<T> {
    let (tx, rx) = mpsc::channel();
    let job: Job = Box::new(move || {
        let _ = tx.send(f());
    });
    JOBS.get()?.lock().ok()?.send(job).ok()?;
    rx.recv_timeout(Duration::from_secs(5)).ok()
}

// ---------- the real taskbar, through UI Automation ----------

thread_local! {
    static UIA: RefCell<Option<IUIAutomation>> = const { RefCell::new(None) };
}

fn uia() -> Option<IUIAutomation> {
    UIA.with(|u| {
        let mut u = u.borrow_mut();
        if u.is_none() {
            *u = unsafe { windows::Win32::System::Com::CoCreateInstance(&CUIAutomation8, None, windows::Win32::System::Com::CLSCTX_INPROC_SERVER).ok() };
        }
        u.clone()
    })
}

struct El {
    el: IUIAutomationElement,
    class: String,
    name: String,
    id: String,
}

fn bstr(r: windows::core::Result<BSTR>) -> String {
    r.map(|b| b.to_string()).unwrap_or_default()
}

/// Every element of one taskbar window (~60 on the main one).
fn elements(tray: HWND) -> Vec<El> {
    let Some(uia) = uia() else { return Vec::new() };
    let mut out = Vec::new();
    unsafe {
        let Ok(cond) = uia.CreateTrueCondition() else { return out };
        // Found from the desktop down (as a child of the root), not with ElementFromHandle: an
        // element made from the handle doesn't reach the taskbar's XAML content (its buttons).
        let Ok(desk) = uia.GetRootElement() else { return out };
        let Ok(tops) = desk.FindAll(TreeScope_Children, &cond) else { return out };
        let mut root = None;
        for i in 0..tops.Length().unwrap_or(0) {
            if let Ok(t) = tops.GetElement(i) {
                if t.CurrentNativeWindowHandle().map(|h| h.0 as isize) == Ok(tray as isize) {
                    root = Some(t);
                    break;
                }
            }
        }
        let Some(root) = root.or_else(|| uia.ElementFromHandle(windows::Win32::Foundation::HWND(tray as *mut _)).ok()) else { return out };
        let Ok(all) = root.FindAll(TreeScope_Descendants, &cond) else { return out };
        for i in 0..all.Length().unwrap_or(0) {
            if let Ok(el) = all.GetElement(i) {
                let class = bstr(el.CurrentClassName());
                let name = bstr(el.CurrentName());
                let id = bstr(el.CurrentAutomationId());
                out.push(El { el, class, name, id });
            }
        }
    }
    out
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

fn class_of(h: HWND) -> String {
    let mut buf = [0u16; 128];
    let n = unsafe { wm::GetClassNameW(h, buf.as_mut_ptr(), buf.len() as i32) };
    String::from_utf16_lossy(&buf[..n.max(0) as usize])
}

/// The main taskbar (the one with the apps and the tray).
fn main_tray() -> Option<HWND> {
    let cls = wide("Shell_TrayWnd");
    let h = unsafe { wm::FindWindowW(cls.as_ptr(), std::ptr::null()) };
    (!h.is_null()).then_some(h)
}

/// The taskbar on the same monitor as `near` (Start and Search open on that screen).
fn tray_near(near: Option<isize>) -> Option<HWND> {
    use windows_sys::Win32::Graphics::Gdi::{MonitorFromWindow, MONITOR_DEFAULTTONEAREST};
    let main = main_tray()?;
    let Some(near) = near else { return Some(main) };
    unsafe extern "system" fn each(h: HWND, l: LPARAM) -> BOOL {
        let out = &mut *(l as *mut Vec<HWND>);
        if class_of(h) == "Shell_SecondaryTrayWnd" {
            out.push(h);
        }
        1
    }
    let mut trays = vec![main];
    unsafe { wm::EnumWindows(Some(each), &mut trays as *mut _ as LPARAM) };
    let mon = unsafe { MonitorFromWindow(near as HWND, MONITOR_DEFAULTTONEAREST) };
    Some(trays.into_iter().find(|&t| unsafe { MonitorFromWindow(t, MONITOR_DEFAULTTONEAREST) } == mon).unwrap_or(main))
}

/// "Google Chrome - 2 running windows pinned" → ("Google Chrome", 2, true).
fn parse_button(name: &str) -> (String, u32, bool) {
    let mut s = name.trim();
    let pinned = s.ends_with(" pinned");
    if pinned {
        s = s[..s.len() - " pinned".len()].trim_end();
    }
    let mut running = 0;
    if let Some(i) = s.rfind(" - ") {
        let tail = &s[i + 3..];
        let mut words = tail.split_whitespace();
        if let (Some(n), Some("running")) = (words.next().and_then(|n| n.parse::<u32>().ok()), words.next()) {
            running = n;
            s = &s[..i];
        }
    }
    (s.to_string(), running, pinned)
}

/// Strip the invisible direction marks Windows puts in tray names.
fn clean(s: &str) -> String {
    s.chars().filter(|c| !matches!(c, '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}')).collect()
}

/// None while the taskbar can't be read (covered by a full-screen game, Explorer restarting).
fn read_taskbar() -> Option<Taskbar> {
    let els = elements(main_tray()?);
    if !els.iter().any(|e| e.class == "Taskbar.TaskListButtonAutomationPeer") {
        return None;
    }
    let mut bar = Taskbar { ok: true, ..Default::default() };
    for e in &els {
        if e.class == "Taskbar.TaskListButtonAutomationPeer" {
            let id = e.id.strip_prefix("Appid: ").unwrap_or(&e.id).to_string();
            let (name, running, pinned) = parse_button(&e.name);
            bar.apps.push(TaskApp { id, name, pinned, running, active: false });
        } else if e.id == "SystemTrayIcon" {
            let name = clean(&e.name);
            let first = name.lines().next().unwrap_or("").trim();
            if let Some(rest) = first.strip_prefix("Network") {
                let all = name.to_lowercase();
                bar.net = if all.contains("no internet") || all.contains("not connected") || rest.trim().is_empty() { "offline".into() } else { rest.trim().to_string() };
            } else if first.starts_with("Volume") {
                let lower = first.to_lowercase();
                bar.volume = if lower.contains("mute") { "muted".into() } else { first.rsplit(": ").next().unwrap_or("").trim().to_string() };
            } else if first.starts_with("Privacy") && name.to_lowercase().contains("microphone") {
                bar.mic = name.split("by:").nth(1).and_then(|t| t.lines().map(str::trim).find(|l| !l.is_empty())).unwrap_or("in_use").to_string();
            }
        }
    }
    Some(bar)
}

/// What the module shows: the taskbar's pinned apps in its order (`base`, from the last time the
/// taskbar could be read: with auto-hide that's only while it's up), with what's open worked
/// out from the windows themselves, so it's right while the taskbar is hidden too. Programs
/// open but not pinned follow, one each, in window order.
fn own(base: &Taskbar, fg: &Fg) -> Taskbar {
    let wins = task_windows();
    let front = fg.last_app();
    let mut used = vec![false; wins.len()];
    let mut apps: Vec<TaskApp> = Vec::new();
    for a in base.apps.iter().filter(|a| a.pinned) {
        let keys = app_keys(&a.id, &a.name);
        let (mut running, mut active) = (0, false);
        for (i, w) in wins.iter().enumerate() {
            if !used[i] && owns(&keys, &w.ids) {
                used[i] = true;
                running += 1;
                active |= Some(w.hwnd) == front;
            }
        }
        apps.push(TaskApp { running, active, ..a.clone() });
    }
    for (i, w) in wins.iter().enumerate() {
        if used[i] {
            continue;
        }
        let Some(path) = w.ids.iter().find(|x| x.ends_with(".exe")) else { continue };
        let active = Some(w.hwnd) == front;
        if let Some(a) = apps.iter_mut().find(|a| !a.pinned && a.id == *path) {
            a.running += 1;
            a.active |= active;
            continue;
        }
        // The taskbar's own name for it if it showed it before, else the program's name.
        let name = base
            .apps
            .iter()
            .find(|a| !a.pinned && owns(&app_keys(&a.id, &a.name), &w.ids))
            .map(|a| a.name.clone())
            .or_else(|| exe_stem(path))
            .unwrap_or_else(|| "app".into());
        apps.push(TaskApp { id: path.clone(), name, pinned: false, running: 1, active });
    }
    Taskbar { ok: true, apps, net: base.net.clone(), volume: volume(), mic: mic() }
}

/// The speakers' volume, "84%" or "muted" (Core Audio, the default output).
fn volume() -> String {
    use windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume;
    use windows::Win32::Media::Audio::{eConsole, eRender, IMMDeviceEnumerator, MMDeviceEnumerator};
    use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_ALL};
    unsafe {
        let Ok(en) = CoCreateInstance::<_, IMMDeviceEnumerator>(&MMDeviceEnumerator, None, CLSCTX_ALL) else { return String::new() };
        let Ok(dev) = en.GetDefaultAudioEndpoint(eRender, eConsole) else { return String::new() };
        let Ok(vol) = dev.Activate::<IAudioEndpointVolume>(CLSCTX_ALL, None) else { return String::new() };
        if vol.GetMute().map(|m| m.as_bool()).unwrap_or(false) {
            return "muted".into();
        }
        vol.GetMasterVolumeLevelScalar().map(|v| format!("{}%", (v * 100.0).round() as i32)).unwrap_or_default()
    }
}

/// The app using the microphone right now, or "": Windows' privacy records (what the mic
/// icon on the taskbar reads), an app with a start time and no stop time is using it.
fn mic() -> String {
    use windows_sys::Win32::System::Registry::*;
    unsafe fn walk(key: HKEY, out: &mut Vec<String>) {
        let mut i = 0;
        loop {
            let mut name = [0u16; 512];
            let mut len = name.len() as u32;
            if RegEnumKeyExW(key, i, name.as_mut_ptr(), &mut len, std::ptr::null(), std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null_mut()) != 0 {
                break;
            }
            i += 1;
            let sub_name = String::from_utf16_lossy(&name[..len as usize]);
            let mut sub: HKEY = std::ptr::null_mut();
            let mut z = name[..len as usize].to_vec();
            z.push(0);
            if RegOpenKeyExW(key, z.as_ptr(), 0, KEY_READ, &mut sub) != 0 {
                continue;
            }
            if sub_name == "NonPackaged" {
                walk(sub, out);
            } else {
                let q = |v: &str| {
                    let w = wide(v);
                    let mut val = 0u64;
                    let mut size = 8u32;
                    let ok = RegQueryValueExW(sub, w.as_ptr(), std::ptr::null(), std::ptr::null_mut(), &mut val as *mut _ as *mut u8, &mut size) == 0;
                    ok.then_some(val)
                };
                if let (Some(start), Some(0)) = (q("LastUsedTimeStart"), q("LastUsedTimeStop")) {
                    if start != 0 {
                        out.push(sub_name);
                    }
                }
            }
            RegCloseKey(sub);
        }
    }
    let path = wide(r"Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\microphone");
    let mut found = Vec::new();
    unsafe {
        let mut key: HKEY = std::ptr::null_mut();
        if RegOpenKeyExW(HKEY_CURRENT_USER, path.as_ptr(), 0, KEY_READ, &mut key) == 0 {
            walk(key, &mut found);
            RegCloseKey(key);
        }
    }
    // "C:#...#Discord.exe" → "discord"; "Microsoft.WindowsSoundRecorder_8wekyb3d8bbwe" → "windowssoundrecorder".
    found
        .first()
        .map(|k| {
            if k.contains('#') {
                exe_stem(&k.replace('#', "\\").to_lowercase()).unwrap_or_else(|| "app".into())
            } else {
                alnum(k.split('_').next().unwrap_or(k).rsplit('.').next().unwrap_or(k))
            }
        })
        .unwrap_or_default()
}

/// With no reading yet: the one saved last time, else the pinned shortcuts (alphabetical, their
/// .lnk path as the id: launch and icon both take a path).
fn fallback(cache: &std::path::Path) -> Taskbar {
    if let Some(t) = std::fs::read(cache).ok().and_then(|b| serde_json::from_slice::<Taskbar>(&b).ok()) {
        return t;
    }
    let mut links: Vec<(String, std::path::PathBuf)> = pinned_links().into_iter().collect();
    links.sort();
    let apps = links
        .into_iter()
        .map(|(_, p)| TaskApp {
            id: p.to_string_lossy().into_owned(),
            name: p.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default(),
            pinned: true,
            running: 0,
            active: false,
        })
        .collect();
    Taskbar { ok: true, apps, ..Default::default() }
}

/// Saved without the live parts (running, active, status), only when the apps change.
fn save(cache: &std::path::Path, t: &Taskbar) {
    let still = Taskbar {
        ok: true,
        apps: t.apps.iter().map(|a| TaskApp { running: 0, active: false, ..a.clone() }).collect(),
        net: t.net.clone(),
        ..Default::default()
    };
    if std::fs::read(cache).ok().and_then(|b| serde_json::from_slice::<Taskbar>(&b).ok()).as_ref() != Some(&still) {
        if let Some(dir) = cache.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        if let Ok(json) = serde_json::to_vec(&still) {
            let _ = std::fs::write(cache, json);
        }
    }
}

// ---------- windows and which app they belong to ----------

/// A window the taskbar would show (visible, not owned, not a tool window, not cloaked).
struct TaskWin {
    hwnd: isize,
    /// Lowercase ids it can match: its AppUserModelID, its package's, its program's path.
    ids: Vec<String>,
}

const SHELL_CLASSES: &[&str] = &[
    "Progman", "WorkerW", "Shell_TrayWnd", "Shell_SecondaryTrayWnd", "Windows.UI.Core.CoreWindow",
    "XamlExplorerHostIslandWindow", "TopLevelWindowForOverflowXamlIsland", "NotifyIconOverflowWindow",
];

fn is_task_window(h: HWND) -> bool {
    unsafe {
        if wm::IsWindowVisible(h) == 0 || !wm::GetWindow(h, wm::GW_OWNER).is_null() {
            return false;
        }
        let ex = wm::GetWindowLongW(h, wm::GWL_EXSTYLE) as u32;
        if ex & wm::WS_EX_TOOLWINDOW != 0 || wm::GetWindowTextLengthW(h) == 0 {
            return false;
        }
        let mut cloaked = 0u32;
        let _ = windows_sys::Win32::Graphics::Dwm::DwmGetWindowAttribute(h, windows_sys::Win32::Graphics::Dwm::DWMWA_CLOAKED as u32, &mut cloaked as *mut _ as *mut _, 4);
        if cloaked != 0 {
            return false;
        }
        let mut pid = 0u32;
        wm::GetWindowThreadProcessId(h, &mut pid);
        pid != std::process::id() && !SHELL_CLASSES.contains(&class_of(h).as_str())
    }
}

/// The window's explicit AppUserModelID (Chrome, Discord, packaged apps' frames, ...).
fn window_aumid(h: HWND) -> Option<String> {
    use windows::Win32::UI::Shell::PropertiesSystem::{IPropertyStore, SHGetPropertyStoreForWindow};
    unsafe {
        let store: IPropertyStore = SHGetPropertyStoreForWindow(windows::Win32::Foundation::HWND(h as *mut _)).ok()?;
        let v = store.GetValue(&windows::Win32::Storage::EnhancedStorage::PKEY_AppUserModel_ID).ok()?;
        let p = windows::Win32::System::Com::StructuredStorage::PropVariantToStringAlloc(&v).ok()?;
        let s = p.to_string().ok();
        windows::Win32::System::Com::CoTaskMemFree(Some(p.0 as *const _));
        s.filter(|s| !s.is_empty())
    }
}

/// The program's path and, for a packaged app, its AppUserModelID.
fn process_ids(h: HWND) -> Vec<String> {
    use windows_sys::Win32::System::Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION};
    let mut out = Vec::new();
    unsafe {
        let mut pid = 0u32;
        wm::GetWindowThreadProcessId(h, &mut pid);
        let p = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if p.is_null() {
            return out;
        }
        let mut buf = [0u16; 1024];
        let mut len = buf.len() as u32;
        if QueryFullProcessImageNameW(p, 0, buf.as_mut_ptr(), &mut len) != 0 {
            out.push(String::from_utf16_lossy(&buf[..len as usize]));
        }
        let mut alen = buf.len() as u32;
        let err = windows::Win32::Storage::Packaging::Appx::GetApplicationUserModelId(
            windows::Win32::Foundation::HANDLE(p as *mut _),
            &mut alen,
            Some(windows::core::PWSTR(buf.as_mut_ptr())),
        );
        if err.0 == 0 && alen > 1 {
            out.push(String::from_utf16_lossy(&buf[..alen as usize - 1]));
        }
        windows_sys::Win32::Foundation::CloseHandle(p);
    }
    out
}

/// Top to bottom (z order), as EnumWindows gives them.
fn task_windows() -> Vec<TaskWin> {
    unsafe extern "system" fn each(h: HWND, l: LPARAM) -> BOOL {
        let out = &mut *(l as *mut Vec<HWND>);
        if is_task_window(h) {
            out.push(h);
        }
        1
    }
    let mut hs: Vec<HWND> = Vec::new();
    unsafe { wm::EnumWindows(Some(each), &mut hs as *mut _ as LPARAM) };
    hs.into_iter()
        .map(|h| {
            let mut ids: Vec<String> = window_aumid(h).into_iter().chain(process_ids(h)).map(|s| norm_id(&s)).collect();
            // File Explorer's windows carry no readable id (they're explorer.exe, the shell).
            if class_of(h) == "CabinetWClass" {
                ids.push(norm_id("Microsoft.Windows.Explorer"));
            }
            // Apps that set their id inside the program (Electron: Discord, VS Code) can't be
            // read from outside: their program's name is the other way to tell.
            if let Some(stem) = ids.iter().find(|i| i.ends_with(".exe")).and_then(|p| exe_stem(p)) {
                ids.push(format!("name:{stem}"));
            }
            ids.dedup();
            TaskWin { hwnd: h as isize, ids }
        })
        .collect()
}

/// A known folder by its GUID ("{6D809377-...}" = Program Files).
fn known_folder(guid: &str) -> Option<String> {
    unsafe {
        let g = windows::Win32::System::Com::CLSIDFromString(PCWSTR(wide(guid).as_ptr())).ok()?;
        let p = windows::Win32::UI::Shell::SHGetKnownFolderPath(&g, windows::Win32::UI::Shell::KNOWN_FOLDER_FLAG(0), None).ok()?;
        let s = p.to_string().ok();
        windows::Win32::System::Com::CoTaskMemFree(Some(p.0 as *const _));
        s
    }
}

/// "{6D809377-...}\Krita (x64)\bin\krita.exe" → "c:\program files\krita (x64)\bin\krita.exe".
fn expand_id(id: &str) -> String {
    if id.starts_with('{') {
        if let Some(end) = id.find("}\\") {
            if let Some(dir) = known_folder(&id[..=end]) {
                return format!("{dir}{}", &id[end + 1..]);
            }
        }
    }
    id.to_string()
}

fn norm_id(id: &str) -> String {
    expand_id(id).replace('/', "\\").to_lowercase()
}

/// "Google Chrome" → "googlechrome": names compared without case, spaces or punctuation.
fn alnum(s: &str) -> String {
    s.chars().filter(|c| c.is_alphanumeric()).flat_map(char::to_lowercase).collect()
}

/// "c:\...\tft squire.exe" → "tftsquire".
fn exe_stem(path: &str) -> Option<String> {
    let file = path.rsplit('\\').next()?;
    let stem = file.strip_suffix(".exe").or_else(|| file.strip_suffix(".EXE"))?;
    Some(alnum(stem)).filter(|s| !s.is_empty())
}

/// A shortcut's target and arguments.
fn link_target(lnk: &std::path::Path) -> Option<(String, String)> {
    use windows::core::Interface;
    use windows::Win32::System::Com::{CoCreateInstance, IPersistFile, CLSCTX_INPROC_SERVER, STGM_READ};
    use windows::Win32::UI::Shell::{IShellLinkW, ShellLink};
    let z = |b: &[u16]| String::from_utf16_lossy(&b[..b.iter().position(|&c| c == 0).unwrap_or(b.len())]);
    unsafe {
        let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).ok()?;
        let file: IPersistFile = link.cast().ok()?;
        file.Load(PCWSTR(wide(&lnk.to_string_lossy()).as_ptr()), STGM_READ).ok()?;
        let mut path = [0u16; 1024];
        link.GetPath(&mut path, std::ptr::null_mut(), 0).ok()?;
        let mut args = [0u16; 1024];
        let _ = link.GetArguments(&mut args);
        Some((z(&path), z(&args)))
    }
}

thread_local! {
    static KEYS: RefCell<HashMap<(String, String), Vec<String>>> = RefCell::new(HashMap::new());
}

/// Everything a window of this taskbar app can match: its id, its pinned shortcut's target
/// (and, for "Update.exe --processStart Discord.exe" launchers, the program started), its name.
fn app_keys(id: &str, name: &str) -> Vec<String> {
    let key = (id.to_string(), name.to_string());
    if let Some(k) = KEYS.with(|m| m.borrow().get(&key).cloned()) {
        return k;
    }
    let mut keys = vec![norm_id(id), format!("name:{}", alnum(name))];
    let path = expand_id(id);
    if let Some(stem) = looks_like_path(&path).then(|| exe_stem(&path.to_lowercase())).flatten() {
        keys.push(format!("name:{stem}"));
    }
    let link = if looks_like_path(&path) && path.to_lowercase().ends_with(".lnk") { Some(std::path::PathBuf::from(&path)) } else { link_for(name) };
    if let Some((target, args)) = link.as_deref().and_then(link_target) {
        keys.push(norm_id(&target));
        let lower = args.to_lowercase();
        let started = lower.split_whitespace().skip_while(|w| *w != "--processstart").nth(1).map(|w| w.trim_matches('"').to_string());
        if let Some(stem) = started.and_then(|e| exe_stem(&e)) {
            keys.push(format!("name:{stem}"));
        } else if let Some(stem) = exe_stem(&target.to_lowercase()) {
            keys.push(format!("name:{stem}"));
        }
    }
    keys.dedup();
    KEYS.with(|m| m.borrow_mut().insert(key, keys.clone()));
    keys
}

fn owns(keys: &[String], win: &[String]) -> bool {
    keys.iter().any(|k| win.contains(k))
}

fn looks_like_path(s: &str) -> bool {
    s.len() > 3 && s.as_bytes()[1] == b':' && s.contains('\\')
}

// ---------- which app was in front ----------

/// The last app window that had the focus, and when the desktop (or a shell panel) took it.
#[derive(Default)]
struct Fg {
    app: Option<isize>,
    /// When the focus last went to something that isn't an app (the desktop, Start, ...).
    left: Option<Instant>,
    /// The app window that had the focus right before it left.
    before_left: Option<isize>,
}

impl Fg {
    fn sample(&mut self) {
        let h = unsafe { wm::GetForegroundWindow() };
        if !h.is_null() && is_task_window(h) {
            self.app = Some(h as isize);
            self.left = None;
        } else if self.left.is_none() {
            self.left = Some(Instant::now());
            self.before_left = self.app;
        }
    }
    /// The app that counts as "in front" for a click: the focused app, or the one that was
    /// focused until the click on the wallpaper took the focus a moment ago.
    fn front(&self) -> Option<isize> {
        let h = match self.left {
            None => self.app,
            Some(t) if t.elapsed() < Duration::from_millis(1500) => self.before_left,
            Some(_) => None,
        };
        // Windows leaves the focus on a window it just minimized: that one isn't in front.
        h.filter(|&h| unsafe { wm::IsIconic(h as HWND) == 0 })
    }
    /// For the "active" mark: the app used last, while it's still a visible window.
    fn last_app(&self) -> Option<isize> {
        self.app.filter(|&h| unsafe { wm::IsWindow(h as HWND) != 0 && wm::IsIconic(h as HWND) == 0 })
    }
}

thread_local! {
    static FG: RefCell<Fg> = RefCell::new(Fg::default());
}

// ---------- clicks ----------

/// Pinned shortcuts, by lowercase name ("google chrome" → its .lnk).
fn pinned_links() -> HashMap<String, std::path::PathBuf> {
    let mut out = HashMap::new();
    let Ok(appdata) = std::env::var("APPDATA") else { return out };
    let dir = std::path::Path::new(&appdata).join(r"Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar");
    if let Ok(rd) = std::fs::read_dir(dir) {
        for e in rd.flatten() {
            let p = e.path();
            if p.extension().is_some_and(|x| x.eq_ignore_ascii_case("lnk")) {
                if let Some(stem) = p.file_stem().and_then(|s| s.to_str()) {
                    out.insert(stem.to_lowercase(), p.clone());
                }
            }
        }
    }
    out
}

/// The app's shortcut by name: the pinned one, else one in the Start menu (yours, then
/// everyone's; Steam's taskbar entry has no pinned .lnk, its Start menu one has the icon).
fn link_for(name: &str) -> Option<std::path::PathBuf> {
    let key = name.to_lowercase();
    if let Some(p) = pinned_links().remove(&key) {
        return Some(p);
    }
    fn find(dir: &std::path::Path, key: &str, depth: u32) -> Option<std::path::PathBuf> {
        let mut subdirs = Vec::new();
        for e in std::fs::read_dir(dir).ok()?.flatten() {
            let p = e.path();
            if p.is_dir() {
                subdirs.push(p);
            } else if p.extension().is_some_and(|x| x.eq_ignore_ascii_case("lnk")) && p.file_stem().and_then(|s| s.to_str()).is_some_and(|s| s.to_lowercase() == key) {
                return Some(p);
            }
        }
        if depth == 0 {
            return None;
        }
        subdirs.into_iter().find_map(|d| find(&d, key, depth - 1))
    }
    ["APPDATA", "PROGRAMDATA"].iter().filter_map(|v| std::env::var(v).ok()).find_map(|root| find(&std::path::Path::new(&root).join(r"Microsoft\Windows\Start Menu\Programs"), &key, 2))
}

fn shell_open(target: &str) -> bool {
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    let op = wide("open");
    let file = wide(target);
    let r = unsafe { ShellExecuteW(std::ptr::null_mut(), op.as_ptr(), file.as_ptr(), std::ptr::null(), std::ptr::null(), wm::SW_SHOWNORMAL) };
    r as isize > 32
}

fn launch(id: &str, name: &str) -> bool {
    if let Some(lnk) = link_for(name) {
        if shell_open(&lnk.to_string_lossy()) {
            return true;
        }
    }
    let path = expand_id(id);
    if looks_like_path(&path) && std::path::Path::new(&path).exists() {
        return shell_open(&path);
    }
    shell_open(&format!("shell:AppsFolder\\{id}"))
}

fn activate(h: HWND) {
    unsafe {
        if wm::IsIconic(h) != 0 {
            wm::ShowWindow(h, wm::SW_RESTORE);
        }
    }
    crate::foreground::force(h);
}

fn click(id: &str, name: &str) -> bool {
    let keys = app_keys(id, name);
    let wins: Vec<isize> = task_windows().into_iter().filter(|w| owns(&keys, &w.ids)).map(|w| w.hwnd).collect();
    let front = FG.with(|f| f.borrow().front());
    REFRESH.store(true, Ordering::SeqCst);
    if wins.is_empty() {
        return launch(id, name);
    }
    match front.and_then(|f| wins.iter().position(|&w| w == f)) {
        // In front and alone: minimize, like the taskbar.
        Some(_) if wins.len() == 1 => unsafe {
            wm::ShowWindow(wins[0] as HWND, wm::SW_MINIMIZE);
        },
        // In front with others: the next window of the app (stable order, so clicks cycle).
        Some(_) => {
            let mut sorted = wins.clone();
            sorted.sort();
            let at = sorted.iter().position(|&w| Some(w) == front).unwrap_or(0);
            activate(sorted[(at + 1) % sorted.len()] as HWND);
        }
        None => activate(wins[0] as HWND),
    }
    true
}

/// Key presses for when the taskbar can't be pressed (Win, Win+S, Win+A).
fn keys(combo: &[u16]) {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP};
    let ev = |vk: u16, up: bool| INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: vk, wScan: 0, dwFlags: if up { KEYEVENTF_KEYUP } else { 0 }, time: 0, dwExtraInfo: 0 } },
    };
    let mut seq: Vec<INPUT> = combo.iter().map(|&k| ev(k, false)).collect();
    seq.extend(combo.iter().rev().map(|&k| ev(k, true)));
    unsafe { SendInput(seq.len() as u32, seq.as_ptr(), std::mem::size_of::<INPUT>() as i32) };
}

fn press(e: &El) -> bool {
    unsafe {
        if let Ok(t) = e.el.GetCurrentPatternAs::<IUIAutomationTogglePattern>(UIA_TogglePatternId) {
            return t.Toggle().is_ok();
        }
        if let Ok(i) = e.el.GetCurrentPatternAs::<IUIAutomationInvokePattern>(UIA_InvokePatternId) {
            return i.Invoke().is_ok();
        }
    }
    false
}

/// Open one of Windows' own panels: "start", "search", "tray" (hidden icons), "quick"
/// (network / volume / devices), "mic" (what's using the microphone).
fn open(what: &str, near: Option<isize>) -> bool {
    const VK_LWIN: u16 = 0x5B;
    let tray = if matches!(what, "start" | "search") { tray_near(near) } else { main_tray() };
    if find_press(what, tray) {
        return true;
    }
    // An auto-hidden taskbar (or one a full-screen app pushed away) has no readable buttons:
    // Win+B brings it up with the focus on the tray, then the real button can be pressed.
    if matches!(what, "tray" | "mic" | "quick") {
        keys(&[VK_LWIN, b'B' as u16]);
        for _ in 0..12 {
            std::thread::sleep(std::time::Duration::from_millis(100));
            if find_press(what, main_tray()) {
                return true;
            }
        }
    }
    match what {
        "start" => keys(&[VK_LWIN]),
        "search" => keys(&[VK_LWIN, b'S' as u16]),
        "tray" => {} // Win+B already put the focus on the tray
        _ => keys(&[VK_LWIN, b'A' as u16]),
    }
    true
}

fn find_press(what: &str, tray: Option<HWND>) -> bool {
    let els = tray.map(elements).unwrap_or_default();
    let find = |f: &dyn Fn(&El) -> bool| els.iter().find(|e| f(e));
    let first = |e: &El| clean(&e.name).lines().next().unwrap_or("").trim().to_string();
    let el = match what {
        "start" => find(&|e| e.id == "StartButton"),
        "search" => find(&|e| e.id == "SearchButton"),
        "tray" => find(&|e| e.id == "SystemTrayIcon" && (e.name.contains("Hidden Icons") || e.class == "SystemTray.NormalButton" && e.name.starts_with("Show"))),
        "mic" => find(&|e| e.id == "SystemTrayIcon" && first(e).starts_with("Privacy") && e.name.to_lowercase().contains("microphone"))
            .or_else(|| find(&|e| e.id == "SystemTrayIcon" && first(e).starts_with("Network"))),
        _ => find(&|e| e.id == "SystemTrayIcon" && (first(e).starts_with("Network") || first(e).starts_with("Volume"))),
    };
    el.is_some_and(press)
}

// ---------- icons ----------

/// The app's icon, as the shell draws it: [width u32][height u32][RGBA bytes], straight alpha.
fn icon(id: &str, name: &str, size: i32) -> Option<Vec<u8>> {
    use windows::Win32::UI::Shell::{IShellItemImageFactory, SHCreateItemFromParsingName, SIIGBF_BIGGERSIZEOK, SIIGBF_ICONONLY};
    let path = expand_id(id);
    let mut sources: Vec<String> = Vec::new();
    if let Some(l) = link_for(name) {
        sources.push(l.to_string_lossy().into_owned());
    }
    if looks_like_path(&path) {
        sources.push(path);
    }
    sources.push(format!("shell:AppsFolder\\{id}"));
    for src in sources {
        let w = wide(&src);
        let Ok(f) = (unsafe { SHCreateItemFromParsingName::<_, _, IShellItemImageFactory>(PCWSTR(w.as_ptr()), None) }) else { continue };
        let Ok(bmp) = (unsafe { f.GetImage(windows::Win32::Foundation::SIZE { cx: size, cy: size }, SIIGBF_ICONONLY | SIIGBF_BIGGERSIZEOK) }) else { continue };
        let out = bitmap_rgba(bmp.0 as _);
        unsafe { windows_sys::Win32::Graphics::Gdi::DeleteObject(bmp.0 as _) };
        if out.is_some() {
            return out;
        }
    }
    None
}

fn bitmap_rgba(bmp: windows_sys::Win32::Graphics::Gdi::HBITMAP) -> Option<Vec<u8>> {
    use windows_sys::Win32::Graphics::Gdi::*;
    unsafe {
        let mut info: BITMAP = std::mem::zeroed();
        if GetObjectW(bmp as _, std::mem::size_of::<BITMAP>() as i32, &mut info as *mut _ as *mut _) == 0 {
            return None;
        }
        let (w, h) = (info.bmWidth, info.bmHeight.abs());
        if w <= 0 || h <= 0 || w > 512 || h > 512 {
            return None;
        }
        let mut bi: BITMAPINFO = std::mem::zeroed();
        bi.bmiHeader.biSize = std::mem::size_of::<BITMAPINFOHEADER>() as u32;
        bi.bmiHeader.biWidth = w;
        bi.bmiHeader.biHeight = -h; // top-down
        bi.bmiHeader.biPlanes = 1;
        bi.bmiHeader.biBitCount = 32;
        bi.bmiHeader.biCompression = BI_RGB;
        let mut px = vec![0u8; (w * h * 4) as usize];
        let dc = GetDC(std::ptr::null_mut());
        let lines = GetDIBits(dc, bmp, 0, h as u32, px.as_mut_ptr() as *mut _, &mut bi, DIB_RGB_COLORS);
        ReleaseDC(std::ptr::null_mut(), dc);
        if lines == 0 {
            return None;
        }
        let has_alpha = px.chunks_exact(4).any(|p| p[3] != 0);
        for p in px.chunks_exact_mut(4) {
            p.swap(0, 2); // BGRA → RGBA
            if !has_alpha {
                p[3] = 255;
            } else if p[3] > 0 && p[3] < 255 {
                // The shell hands over premultiplied alpha; the page wants it straight.
                let a = p[3] as u32;
                for c in &mut p[..3] {
                    *c = ((*c as u32 * 255 + a / 2) / a).min(255) as u8;
                }
            }
        }
        let mut out = Vec::with_capacity(px.len() + 8);
        out.extend_from_slice(&(w as u32).to_le_bytes());
        out.extend_from_slice(&(h as u32).to_le_bytes());
        out.extend_from_slice(&px);
        Some(out)
    }
}

// ---------- commands ----------

#[tauri::command]
pub fn get_taskbar() -> Option<Taskbar> {
    REFRESH.store(true, Ordering::SeqCst);
    LAST.lock().ok().and_then(|l| l.clone())
}

#[tauri::command(async)]
pub fn taskbar_click(id: String, name: String) -> bool {
    on_thread(move || click(&id, &name)).unwrap_or(false)
}

#[tauri::command(async)]
pub fn taskbar_open(window: WebviewWindow, what: String) -> bool {
    let near = window.hwnd().ok().map(|h| h.0 as isize);
    on_thread(move || open(&what, near)).unwrap_or(false)
}

#[tauri::command(async)]
pub fn taskbar_icon(id: String, name: String, size: u32) -> Result<tauri::ipc::Response, String> {
    let size = size.clamp(16, 256) as i32;
    on_thread(move || icon(&id, &name, size)).flatten().map(tauri::ipc::Response::new).ok_or_else(|| "no icon".into())
}

pub fn spawn(app: AppHandle) {
    let cache = app.path().app_cache_dir().unwrap_or_else(|_| std::env::temp_dir()).join("taskbar.json");
    let (tx, rx) = mpsc::channel::<Job>();
    let _ = JOBS.set(Mutex::new(tx));
    std::thread::Builder::new()
        .name("substrate-taskbar".into())
        .spawn(move || {
            let _ = unsafe { windows::Win32::System::Com::CoInitializeEx(None, windows::Win32::System::Com::COINIT_MULTITHREADED) };
            let mut last: Option<Taskbar> = None;
            let mut base: Option<Taskbar> = None;
            let mut next = Instant::now();
            loop {
                match rx.recv_timeout(Duration::from_millis(100)) {
                    Ok(job) => job(),
                    Err(RecvTimeoutError::Timeout) => {}
                    Err(RecvTimeoutError::Disconnected) => break,
                }
                let paused = app.state::<AppState>().all_paused.load(Ordering::SeqCst);
                if !wanted() || paused {
                    continue;
                }
                FG.with(|f| f.borrow_mut().sample());
                if REFRESH.swap(false, Ordering::SeqCst) {
                    next = next.min(Instant::now() + Duration::from_millis(300));
                }
                if Instant::now() < next {
                    continue;
                }
                next = Instant::now() + Duration::from_millis(1500);
                // The taskbar itself, when it can be read, gives the pinned apps' order and the
                // network name; everything else is worked out here (see own()).
                if let Some(t) = read_taskbar() {
                    save(&cache, &t);
                    base = Some(t);
                }
                let b = base.get_or_insert_with(|| fallback(&cache));
                let now = FG.with(|f| own(b, &f.borrow()));
                if last.as_ref() != Some(&now) {
                    let _ = app.emit("substrate:taskbar", now.clone());
                    if let Ok(mut l) = LAST.lock() {
                        *l = Some(now.clone());
                    }
                    last = Some(now);
                }
            }
        })
        .expect("failed to start taskbar thread");
}

#[cfg(test)]
mod tests {
    use super::parse_button;
    #[test]
    fn button_names() {
        assert_eq!(parse_button("File Explorer pinned"), ("File Explorer".into(), 0, true));
        assert_eq!(parse_button("Google Chrome - 1 running window pinned"), ("Google Chrome".into(), 1, true));
        assert_eq!(parse_button("Notepad - 3 running windows"), ("Notepad".into(), 3, false));
        assert_eq!(parse_button("Some - App pinned"), ("Some - App".into(), 0, true));
    }
}
