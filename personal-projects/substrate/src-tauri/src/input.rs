//! Mouse input for the wallpaper while it sits behind the desktop.
//!
//! Windows sends mouse input to the desktop's icon layer, not to us. We listen with Raw
//! Input (passive: it never delays or blocks the mouse for other apps), work out ourselves
//! whether the cursor is over bare desktop (not an app window, not a desktop icon), and if so
//! tell that wallpaper's page where the pointer is and what the buttons did, as
//! `substrate:pointer` events. The page draws hover and handles clicks from those (ui/pointer.ts).
//!
//! We never post mouse messages to the WebView itself. That's what Substrate did before
//! v0.10, and Chromium cross-checks such messages with the real cursor: every posted move
//! made it ask Windows to track the mouse, and as the real cursor was over the icon layer,
//! Windows answered with an immediate "mouse left" (hover flickered on and off); a posted
//! click made it focus its window, which activated the wallpaper and raised it above the
//! icons until the next z-order check (icons vanished behind it). Now nothing ever gives the
//! WebView focus, so the wallpaper keeps its place below the icons.
//!
//! Cost control: moves are coalesced to ~120 per second, and while every wallpaper is
//! paused (e.g. a fullscreen game) moves aren't sent at all: only button presses are, so a
//! side-button press on another monitor's desktop still works while you play.
//!
//! The side mouse buttons (back / forward) open the media carousel (`substrate:summon`). The
//! middle button is not used (it proved unreliable on the user's mouse).

use crate::desktop::{self, Hwnd};
use crate::AppState;
use std::sync::atomic::{AtomicIsize, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, WPARAM};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::UI::Input::*;
use windows_sys::Win32::UI::WindowsAndMessaging::*;

const MOVE_INTERVAL: Duration = Duration::from_millis(8);
const TIMER_FLUSH: usize = 1;
const TIMER_CHECK: usize = 2;

struct Forwarder {
    app: AppHandle,
    registered: bool,
    /// The wallpaper window the pointer was last over (for leave events), 0 = none.
    hover: Hwnd,
    last_move: Instant,
    pending_move: bool,
}

static mut FORWARDER: Option<Forwarder> = None;

#[allow(static_mut_refs)]
fn fwd() -> &'static mut Forwarder {
    unsafe { FORWARDER.as_mut().unwrap() }
}

pub fn spawn(app: AppHandle) {
    std::thread::Builder::new()
        .name("substrate-input".into())
        .spawn(move || unsafe {
            FORWARDER = Some(Forwarder { app, registered: false, hover: 0, last_move: Instant::now(), pending_move: false });
            let class: Vec<u16> = "SubstrateInput\0".encode_utf16().collect();
            let wc = WNDCLASSW {
                lpfnWndProc: Some(wnd_proc),
                hInstance: GetModuleHandleW(std::ptr::null()),
                lpszClassName: class.as_ptr(),
                ..std::mem::zeroed()
            };
            RegisterClassW(&wc);
            // A hidden, never-shown window just to receive Raw Input and timers.
            let hwnd = CreateWindowExW(
                WS_EX_TOOLWINDOW,
                class.as_ptr(),
                class.as_ptr(),
                0,
                0, 0, 0, 0,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                wc.hInstance,
                std::ptr::null(),
            );
            INPUT_HWND.store(hwnd as isize, Ordering::SeqCst);
            SetTimer(hwnd, TIMER_CHECK, 500, None);
            sync_registration(hwnd);
            let mut msg: MSG = std::mem::zeroed();
            while GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) > 0 {
                DispatchMessageW(&msg);
            }
        })
        .expect("failed to start input thread");
}

/// Listen unless every wallpaper is in front mode (then they get real input).
unsafe fn sync_registration(hwnd: HWND) {
    let f = fwd();
    let state = f.app.state::<AppState>();
    let want = !state.front.load(Ordering::SeqCst);
    if want == f.registered {
        return;
    }
    let dev = RAWINPUTDEVICE {
        usUsagePage: 0x01, // generic desktop
        usUsage: 0x02,     // mouse
        dwFlags: if want { RIDEV_INPUTSINK } else { RIDEV_REMOVE },
        hwndTarget: if want { hwnd } else { std::ptr::null_mut() },
    };
    if RegisterRawInputDevices(&dev, 1, std::mem::size_of::<RAWINPUTDEVICE>() as u32) != 0 {
        f.registered = want;
    }
}

/// Which wallpaper window is under the cursor, if the cursor is over bare desktop.
fn wall_under(pt: POINT) -> Option<Hwnd> {
    if desktop::under(pt.x, pt.y) != desktop::Under::Desktop {
        return None;
    }
    wall_at(pt)
}

/// The wallpaper window under a screen point, ignoring what covers it.
fn wall_at(pt: POINT) -> Option<Hwnd> {
    let state = fwd().app.state::<AppState>();
    let geo = state.geometry.lock().ok()?;
    geo.iter()
        .find(|g| !g.front && pt.x >= g.rect.left && pt.x < g.rect.right && pt.y >= g.rect.top && pt.y < g.rect.bottom)
        .map(|g| g.hwnd)
}

/// What the page gets: where the pointer is (physical px in that window) and what happened.
#[derive(serde::Serialize, Clone)]
struct Pointer {
    /// "move" | "down" | "up" | "leave" | "wheel" | "summon"
    kind: &'static str,
    x: i32,
    y: i32,
    /// DOM button number (0 left, 2 right) for down/up.
    button: i32,
    /// Windows wheel units for "wheel": +120 = one notch away from the user (scroll up).
    delta: i16,
}

fn emit(wall: Hwnd, kind: &'static str, pt: POINT, button: i32, delta: i16) {
    let app = &fwd().app;
    let (x, y) = desktop::screen_to_client(wall, pt.x, pt.y);
    let p = Pointer { kind, x, y, button, delta };
    for (label, w) in app.webview_windows() {
        if w.hwnd().map(|h| h.0 as Hwnd == wall).unwrap_or(false) {
            // The side buttons keep their own event (the page opens the carousel from it).
            let name = if kind == "summon" { "substrate:summon" } else { "substrate:pointer" };
            let _ = app.emit_to(label.as_str(), name, p);
            return;
        }
    }
}

/// The pointer left the wallpaper it was over (onto a window, an icon or another monitor).
fn leave() {
    let f = fwd();
    if f.hover != 0 {
        let wall = f.hover;
        f.hover = 0;
        emit(wall, "leave", POINT { x: 0, y: 0 }, 0, 0);
    }
}

/// Send one pointer event at the current cursor position, if it's over a wallpaper.
fn forward(kind: &'static str, button: i32, delta: i16) {
    let mut pt = POINT { x: 0, y: 0 };
    unsafe { GetCursorPos(&mut pt) };
    if kind == "summon" {
        // The side buttons open the carousel anywhere on the desktop, icons included.
        if desktop::under(pt.x, pt.y) != desktop::Under::Window {
            if let Some(wall) = wall_at(pt) {
                emit(wall, kind, pt, button, delta);
            }
        }
        return;
    }
    let Some(wall) = wall_under(pt) else {
        leave();
        return;
    };
    let f = fwd();
    if f.hover != wall {
        leave();
        f.hover = wall;
    }
    emit(wall, kind, pt, button, delta);
}

// ---------- Module edit mode: real drags on the wallpaper ----------
//
// A drag on the bare desktop normally draws Explorer's selection rectangle over the icons.
// While a wallpaper is arranging modules, a low-level mouse hook (installed only then, on
// this thread) takes the left button over that wallpaper away from Explorer and gives it to
// the page instead. Between press and release the page keeps getting the moves and the
// release wherever the cursor goes (like mouse capture). Nothing else is touched: moves
// always pass through, and the hook is removed as soon as editing ends.

/// Wallpaper windows (top-level hwnds) that are in module edit mode.
static EDITING: Mutex<Vec<Hwnd>> = Mutex::new(Vec::new());
static INPUT_HWND: AtomicIsize = AtomicIsize::new(0);
const WM_APP_SYNC_HOOK: u32 = WM_APP + 1;
static mut HOOK: HHOOK = std::ptr::null_mut();
/// The wallpaper window that owns the current drag (0 = no drag).
static DRAG: AtomicIsize = AtomicIsize::new(0);
/// When the hook last ran (ms since START). Windows silently removes a low-level hook that is
/// ever too slow to answer; raw input still sees the mouse, so a hook that has gone quiet
/// while the mouse moves is dead: it is put back, and a drag it was holding is ended
/// (v0.12: a stuck drag swallowed every move and left click until restart).
static HOOK_SEEN: AtomicIsize = AtomicIsize::new(0);
/// Raw mouse events since the hook last ran (the hook sees every one of them too).
static UNSEEN: AtomicIsize = AtomicIsize::new(0);
static START: std::sync::OnceLock<Instant> = std::sync::OnceLock::new();
fn now_ms() -> isize {
    START.get_or_init(Instant::now).elapsed().as_millis() as isize
}

/// Called by the page: this wallpaper window starts/stops arranging modules.
pub fn set_editing(wall: Hwnd, on: bool) {
    if let Ok(mut e) = EDITING.lock() {
        e.retain(|&w| w != wall && desktop::is_window(w));
        if on {
            e.push(wall);
        }
    }
    let hwnd = INPUT_HWND.load(Ordering::SeqCst);
    if hwnd != 0 {
        unsafe { PostMessageW(hwnd as HWND, WM_APP_SYNC_HOOK, 0, 0) };
    }
}

unsafe fn sync_hook() {
    let want = EDITING
        .lock()
        .map(|mut e| {
            e.retain(|&w| desktop::is_window(w)); // windows rebuilt (span change) are gone
            !e.is_empty()
        })
        .unwrap_or(false);
    if want && HOOK.is_null() {
        HOOK = SetWindowsHookExW(WH_MOUSE_LL, Some(hook_proc), GetModuleHandleW(std::ptr::null()), 0);
        HOOK_SEEN.store(now_ms(), Ordering::SeqCst);
    } else if !want && !HOOK.is_null() {
        UnhookWindowsHookEx(HOOK);
        HOOK = std::ptr::null_mut();
        DRAG.store(0, Ordering::SeqCst);
    }
}

/// The hook went quiet while the mouse moved (Windows removed it): end its drag, put it back.
unsafe fn heal_hook() {
    if HOOK.is_null() {
        return;
    }
    // Both: many mouse events and a while without the hook (the first move after a still
    // spell may reach raw input a moment before the hook).
    if UNSEEN.fetch_add(1, Ordering::SeqCst) < 40 || now_ms() - HOOK_SEEN.load(Ordering::SeqCst) < 400 {
        return;
    }
    UNSEEN.store(0, Ordering::SeqCst);
    eprintln!("[substrate] mouse hook was removed by Windows: putting it back");
    let wall = DRAG.swap(0, Ordering::SeqCst);
    if wall != 0 && desktop::is_window(wall) {
        let mut pt = POINT { x: 0, y: 0 };
        GetCursorPos(&mut pt);
        emit(wall, "up", pt, 0, 0);
    }
    UnhookWindowsHookEx(HOOK);
    HOOK = std::ptr::null_mut();
    sync_hook();
}

unsafe extern "system" fn hook_proc(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    HOOK_SEEN.store(now_ms(), Ordering::SeqCst);
    UNSEEN.store(0, Ordering::SeqCst);
    if code == HC_ACTION as i32 {
        let info = &*(lparam as *const MSLLHOOKSTRUCT);
        let pt = info.pt;
        match wparam as u32 {
            // While hooked (modules being arranged, or a 3D model as the wallpaper) a right
            // click on bare desktop opens nothing: Explorer's menu would sit on top of the
            // wallpaper (user asked, v0.12).
            WM_RBUTTONDOWN | WM_RBUTTONUP => {
                let editing = EDITING.lock().map(|e| e.clone()).unwrap_or_default();
                if !menu_open() && wall_under(pt).is_some_and(|w| editing.contains(&w)) {
                    return 1;
                }
            }
            WM_LBUTTONDOWN => {
                // A Windows menu is open (opened before the hook, or from an icon): the click
                // must reach it so clicking off closes it.
                if menu_open() {
                    return CallNextHookEx(std::ptr::null_mut(), code, wparam, lparam);
                }
                let editing = EDITING.lock().map(|e| e.clone()).unwrap_or_default();
                if let Some(wall) = wall_under(pt).filter(|w| editing.contains(w)) {
                    DRAG.store(wall, Ordering::SeqCst);
                    let f = fwd();
                    if f.hover != wall {
                        leave();
                        f.hover = wall;
                    }
                    emit(wall, "move", pt, 0, 0);
                    emit(wall, "down", pt, 0, 0);
                    return 1; // Explorer never sees it: no selection rectangle
                }
            }
            WM_MOUSEMOVE => {
                let wall = DRAG.load(Ordering::SeqCst);
                if wall != 0 {
                    emit(wall, "move", pt, 0, 0); // the cursor still moves
                }
            }
            WM_LBUTTONUP => {
                let wall = DRAG.swap(0, Ordering::SeqCst);
                if wall != 0 {
                    emit(wall, "up", pt, 0, 0);
                    return 1;
                }
            }
            _ => {}
        }
    }
    CallNextHookEx(std::ptr::null_mut(), code, wparam, lparam)
}

/// A popup menu (class #32768: Explorer's right-click menu, any context menu) is showing.
fn menu_open() -> bool {
    let class: Vec<u16> = "#32768\0".encode_utf16().collect();
    unsafe {
        // Windows keeps a hidden one around: look at each.
        let mut h: HWND = std::ptr::null_mut();
        loop {
            h = FindWindowExW(std::ptr::null_mut(), h, class.as_ptr(), std::ptr::null());
            if h.is_null() {
                return false;
            }
            if IsWindowVisible(h) != 0 {
                return true;
            }
        }
    }
}

/// True while the edit hook owns the left button (raw input must not send it as well).
fn hook_owns_left(pt: POINT) -> bool {
    let hooked = unsafe { !HOOK.is_null() };
    if !hooked {
        return false;
    }
    if DRAG.load(Ordering::SeqCst) != 0 {
        return true;
    }
    match wall_at(pt) {
        Some(w) => EDITING.lock().map(|e| e.contains(&w)).unwrap_or(false),
        None => false,
    }
}

unsafe extern "system" fn wnd_proc(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    match msg {
        WM_INPUT => {
            let mut raw: RAWINPUT = std::mem::zeroed();
            let mut size = std::mem::size_of::<RAWINPUT>() as u32;
            let got = GetRawInputData(
                lparam as HRAWINPUT,
                RID_INPUT,
                &mut raw as *mut _ as *mut _,
                &mut size,
                std::mem::size_of::<RAWINPUTHEADER>() as u32,
            );
            if got != u32::MAX && raw.header.dwType == RIM_TYPEMOUSE {
                let m = raw.data.mouse;
                let flags = m.Anonymous.Anonymous.usButtonFlags as u32;
                let wheel = m.Anonymous.Anonymous.usButtonData as i16;
                // (raw flag, event kind, DOM button)
                let buttons = [
                    (RI_MOUSE_LEFT_BUTTON_DOWN, "down", 0),
                    (RI_MOUSE_LEFT_BUTTON_UP, "up", 0),
                    (RI_MOUSE_RIGHT_BUTTON_DOWN, "down", 2),
                    (RI_MOUSE_RIGHT_BUTTON_UP, "up", 2),
                    (RI_MOUSE_BUTTON_4_DOWN, "summon", 3),
                    (RI_MOUSE_BUTTON_5_DOWN, "summon", 4),
                ];
                let mut any_button = false;
                let mut pt = POINT { x: 0, y: 0 };
                GetCursorPos(&mut pt);
                // A drag whose window is gone (rebuilt) is over.
                let d = DRAG.load(Ordering::SeqCst);
                if d != 0 && !desktop::is_window(d) {
                    DRAG.store(0, Ordering::SeqCst);
                }
                heal_hook();
                let hooked_left = hook_owns_left(pt);
                for (bit, kind, button) in buttons {
                    if flags & bit == 0 {
                        continue;
                    }
                    any_button = true;
                    if button == 0 && kind == "up" {
                        desktop::icons::invalidate(); // the click may have dragged an icon
                    }
                    if hooked_left && button == 0 {
                        continue; // the edit hook already gave this one to the page
                    }
                    if kind != "summon" {
                        forward("move", 0, 0); // the page knows exactly where the press is
                    }
                    forward(kind, button, 0);
                }
                if flags & RI_MOUSE_WHEEL != 0 {
                    forward("wheel", 0, wheel);
                    any_button = true;
                }
                let all_paused = fwd().app.state::<AppState>().all_paused.load(Ordering::SeqCst);
                if !any_button && DRAG.load(Ordering::SeqCst) == 0 && !all_paused {
                    let f = fwd();
                    if f.last_move.elapsed() >= MOVE_INTERVAL {
                        f.last_move = Instant::now();
                        f.pending_move = false;
                        forward("move", 0, 0);
                    } else if !f.pending_move {
                        f.pending_move = true;
                        SetTimer(hwnd, TIMER_FLUSH, MOVE_INTERVAL.as_millis() as u32, None);
                    }
                }
            }
            DefWindowProcW(hwnd, msg, wparam, lparam)
        }
        WM_TIMER => {
            if wparam == TIMER_FLUSH {
                KillTimer(hwnd, TIMER_FLUSH);
                let f = fwd();
                if f.pending_move {
                    f.pending_move = false;
                    f.last_move = Instant::now();
                    forward("move", 0, 0);
                }
            } else if wparam == TIMER_CHECK {
                sync_registration(hwnd);
            }
            0
        }
        WM_APP_SYNC_HOOK => {
            sync_hook();
            0
        }
        _ => DefWindowProcW(hwnd, msg, wparam, lparam),
    }
}
