//! Mouse forwarding: makes the wallpaper interactive while it sits behind the desktop.
//!
//! Windows sends mouse input to the desktop's icon layer, not to us. We listen with Raw
//! Input (passive: it never delays or blocks the mouse for other apps) and, when the cursor
//! is over bare desktop, re-post the event to the wallpaper's WebView window. When an app
//! window covers that spot, nothing is forwarded and the app gets the input as normal.
//!
//! Cost control: mouse moves are coalesced to ~120 per second, and while every wallpaper is
//! paused (e.g. a fullscreen game) moves aren't forwarded at all: only button presses are, so
//! a side-button press on another monitor's desktop still works while you play.
//!
//! The side mouse buttons (back / forward) open the media carousel: they reach the page as a
//! `substrate:summon` event, never as posted messages (Chromium would navigate "back"). The
//! middle button is not used (it proved unreliable on the user's mouse).

use crate::desktop::{self, Hwnd};
use crate::AppState;
use std::sync::atomic::{AtomicIsize, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};
use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, WPARAM};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::UI::Input::KeyboardAndMouse::GetAsyncKeyState;
use windows_sys::Win32::UI::Input::*;
use windows_sys::Win32::UI::WindowsAndMessaging::*;

const MOVE_INTERVAL: Duration = Duration::from_millis(8);
const TIMER_FLUSH: usize = 1;
const TIMER_CHECK: usize = 2;
const MK_LBUTTON: usize = 0x01;
const MK_RBUTTON: usize = 0x02;
const MK_MBUTTON: usize = 0x10;
const WM_MOUSELEAVE: u32 = 0x02A3;

struct Forwarder {
    app: AppHandle,
    registered: bool,
    /// The wallpaper input window the cursor was last over (for leave events).
    hover: Hwnd,
    last_move: Instant,
    pending_move: bool,
    /// Cached WebView input window per wallpaper window.
    targets: Vec<(Hwnd, Hwnd)>,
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
            FORWARDER = Some(Forwarder {
                app,
                registered: false,
                hover: 0,
                last_move: Instant::now(),
                pending_move: false,
                targets: Vec::new(),
            });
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

fn target_for(wall: Hwnd) -> Hwnd {
    let f = fwd();
    if let Some(&(_, t)) = f.targets.iter().find(|(w, t)| *w == wall && desktop::is_window(*t)) {
        return t;
    }
    let t = desktop::input_target(wall);
    f.targets.retain(|(w, _)| *w != wall && desktop::is_window(*w));
    if t != 0 {
        f.targets.push((wall, t));
    }
    t
}

fn button_state() -> usize {
    // The live state: this thread never handles mouse messages, so its own key state is stale.
    let down = |vk: i32| unsafe { (GetAsyncKeyState(vk) as u16 & 0x8000) != 0 };
    let mut s = 0usize;
    if down(0x01) { s |= MK_LBUTTON; }
    if down(0x02) { s |= MK_RBUTTON; }
    if down(0x04) { s |= MK_MBUTTON; }
    s
}

fn make_lparam(x: i32, y: i32) -> LPARAM {
    ((y as u16 as u32) << 16 | (x as u16 as u32)) as LPARAM
}

/// Find which wallpaper window is under the cursor, if the cursor is over bare desktop.
fn wall_under(pt: POINT) -> Option<Hwnd> {
    if !desktop::is_bare_desktop(pt.x, pt.y) {
        return None;
    }
    let state = fwd().app.state::<AppState>();
    let geo = state.geometry.lock().ok()?;
    geo.iter()
        .find(|g| !g.front && pt.x >= g.rect.left && pt.x < g.rect.right && pt.y >= g.rect.top && pt.y < g.rect.bottom)
        .map(|g| g.hwnd)
}

/// The wallpaper window under a screen point, ignoring what covers it.
fn wall_at(pt: POINT) -> Option<Hwnd> {
    let state = fwd().app.state::<AppState>();
    let geo = state.geometry.lock().ok()?;
    geo.iter()
        .find(|g| !g.front && pt.x >= g.rect.left && pt.x < g.rect.right && pt.y >= g.rect.top && pt.y < g.rect.bottom)
        .map(|g| g.hwnd)
}

// ---------- Module edit mode: real drags on the wallpaper ----------
//
// A drag on the bare desktop normally draws Explorer's selection rectangle over the icons.
// While a wallpaper is arranging modules, a low-level mouse hook (installed only then, on
// this thread) takes the left button over that wallpaper away from Explorer and hands it to
// the page instead. Between press and release the page keeps getting the moves and the
// release wherever the cursor goes (like mouse capture). Nothing else is touched: moves
// always pass through, and the hook is removed as soon as editing ends.

/// Wallpaper windows (top-level hwnds) that are in module edit mode.
static EDITING: Mutex<Vec<Hwnd>> = Mutex::new(Vec::new());
static INPUT_HWND: AtomicIsize = AtomicIsize::new(0);
const WM_APP_SYNC_HOOK: u32 = WM_APP + 1;
static mut HOOK: HHOOK = std::ptr::null_mut();
/// The wallpaper input window that owns the current drag (0 = no drag).
static DRAG: AtomicIsize = AtomicIsize::new(0);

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
    let want = EDITING.lock().map(|e| !e.is_empty()).unwrap_or(false);
    if want && HOOK.is_null() {
        HOOK = SetWindowsHookExW(WH_MOUSE_LL, Some(hook_proc), GetModuleHandleW(std::ptr::null()), 0);
    } else if !want && !HOOK.is_null() {
        UnhookWindowsHookEx(HOOK);
        HOOK = std::ptr::null_mut();
        DRAG.store(0, Ordering::SeqCst);
    }
}

unsafe extern "system" fn hook_proc(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code == HC_ACTION as i32 {
        let info = &*(lparam as *const MSLLHOOKSTRUCT);
        let msg = wparam as u32;
        let pt = info.pt;
        match msg {
            WM_LBUTTONDOWN => {
                let editing = EDITING.lock().map(|e| e.clone()).unwrap_or_default();
                if let Some(wall) = wall_under(pt).filter(|w| editing.contains(w)) {
                    let target = target_for(wall);
                    if target != 0 {
                        DRAG.store(target, Ordering::SeqCst);
                        post_at(target, WM_MOUSEMOVE, 0, pt);
                        post_at(target, WM_LBUTTONDOWN, MK_LBUTTON, pt);
                        return 1; // Explorer never sees it: no selection rectangle
                    }
                }
            }
            WM_MOUSEMOVE => {
                let target = DRAG.load(Ordering::SeqCst);
                if target != 0 {
                    post_at(target, WM_MOUSEMOVE, MK_LBUTTON, pt); // the cursor still moves
                }
            }
            WM_LBUTTONUP => {
                let target = DRAG.swap(0, Ordering::SeqCst);
                if target != 0 {
                    post_at(target, WM_LBUTTONUP, 0, pt);
                    return 1;
                }
            }
            _ => {}
        }
    }
    CallNextHookEx(std::ptr::null_mut(), code, wparam, lparam)
}

unsafe fn post_at(target: Hwnd, msg: u32, keys: usize, pt: POINT) {
    let (x, y) = desktop::screen_to_client(target, pt.x, pt.y);
    PostMessageW(target as HWND, msg, keys as WPARAM, make_lparam(x, y));
}

/// True while the edit hook owns the left button (raw input must not forward it as well).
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

#[derive(serde::Serialize, Clone)]
struct Wheel {
    /// Position in the window, physical pixels.
    x: i32,
    y: i32,
    /// Windows wheel units: +120 = one notch away from the user (scroll up).
    delta: i16,
}

fn send_wheel(wall: Hwnd, x: i32, y: i32, delta: i16) {
    send_event(wall, "substrate:wheel", Wheel { x, y, delta });
}

fn send_event(wall: Hwnd, name: &str, payload: Wheel) {
    use tauri::Emitter;
    let app = &fwd().app;
    for (label, w) in app.webview_windows() {
        if w.hwnd().map(|h| h.0 as Hwnd == wall).unwrap_or(false) {
            let _ = app.emit_to(label.as_str(), name, payload);
            return;
        }
    }
}

unsafe fn leave() {
    let f = fwd();
    if f.hover != 0 {
        PostMessageW(f.hover as HWND, WM_MOUSELEAVE, 0, 0);
        f.hover = 0;
    }
}

/// Forward one event (`msg` = WM_MOUSEMOVE / button / wheel) at the current cursor position.
unsafe fn forward(msg: u32, wheel: i16) {
    let mut pt = POINT { x: 0, y: 0 };
    GetCursorPos(&mut pt);
    let Some(wall) = wall_under(pt) else {
        leave();
        return;
    };
    let target = target_for(wall);
    if target == 0 {
        return;
    }
    let f = fwd();
    if f.hover != target {
        leave();
        f.hover = target;
    }
    let keys = button_state();
    if msg == WM_XBUTTONDOWN {
        // A side button opens the media carousel: sent as an event, not a posted message.
        let (x, y) = desktop::screen_to_client(target, pt.x, pt.y);
        send_event(wall, "substrate:summon", Wheel { x, y, delta: 0 });
        return;
    }
    if msg == WM_MOUSEWHEEL {
        // Chromium drops a posted wheel message unless its own window is the one under
        // the cursor (never true behind the desktop), so hand the wheel to the page as an
        // event instead; the page turns it into a normal wheel event at that spot.
        let (x, y) = desktop::screen_to_client(target, pt.x, pt.y);
        send_wheel(wall, x, y, wheel);
    } else {
        let (x, y) = desktop::screen_to_client(target, pt.x, pt.y);
        PostMessageW(target as HWND, msg, keys as WPARAM, make_lparam(x, y));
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
                let pairs = [
                    (RI_MOUSE_LEFT_BUTTON_DOWN, WM_LBUTTONDOWN),
                    (RI_MOUSE_LEFT_BUTTON_UP, WM_LBUTTONUP),
                    (RI_MOUSE_RIGHT_BUTTON_DOWN, WM_RBUTTONDOWN),
                    (RI_MOUSE_RIGHT_BUTTON_UP, WM_RBUTTONUP),
                    (RI_MOUSE_BUTTON_4_DOWN, WM_XBUTTONDOWN),
                    (RI_MOUSE_BUTTON_5_DOWN, WM_XBUTTONDOWN),
                ];
                let mut any_button = false;
                let mut pt = POINT { x: 0, y: 0 };
                GetCursorPos(&mut pt);
                let hooked_left = hook_owns_left(pt);
                for (bit, wm) in pairs {
                    if flags & bit != 0 {
                        if hooked_left && (wm == WM_LBUTTONDOWN || wm == WM_LBUTTONUP) {
                            any_button = true;
                            continue; // the edit hook already handed this one to the page
                        }
                        if wm != WM_XBUTTONDOWN {
                            forward(WM_MOUSEMOVE, 0); // make sure the page knows where we are
                        }
                        forward(wm, 0);
                        any_button = true;
                    }
                }
                if flags & RI_MOUSE_WHEEL != 0 {
                    forward(WM_MOUSEWHEEL, wheel);
                    any_button = true;
                }
                let all_paused = fwd().app.state::<AppState>().all_paused.load(Ordering::SeqCst);
                if !any_button && DRAG.load(Ordering::SeqCst) == 0 && !all_paused {
                    let f = fwd();
                    if f.last_move.elapsed() >= MOVE_INTERVAL {
                        f.last_move = Instant::now();
                        f.pending_move = false;
                        forward(WM_MOUSEMOVE, 0);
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
                    forward(WM_MOUSEMOVE, 0);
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
