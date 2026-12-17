//! Win32 plumbing: finding the desktop layer behind the icons, attaching windows to it,
//! listing monitors, and detecting fullscreen apps.
//!
//! Two desktop layouts exist:
//! - Classic (Windows 10 / 11 before 24H2): after message 0x052C, Explorer creates a
//!   top-level `WorkerW` window behind the icon layer. We become its child.
//! - Raised desktop (Windows 11 24H2+): `Progman` holds both the icon layer
//!   (`SHELLDLL_DefView`) and a child `WorkerW` (the static wallpaper). We become a child
//!   of `Progman`, placed directly below the icon layer and above the static wallpaper.

use std::ptr::null;
use windows_sys::Win32::Foundation::{BOOL, HWND, LPARAM, POINT, RECT, TRUE};
use windows_sys::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
use windows_sys::Win32::Graphics::Gdi::{
    EnumDisplayMonitors, GetMonitorInfoW, MapWindowPoints, MonitorFromWindow, HDC, HMONITOR,
    MONITORINFO, MONITOR_DEFAULTTONULL,
};
use windows_sys::Win32::UI::Shell::{SHQueryUserNotificationState, QUNS_RUNNING_D3D_FULL_SCREEN};
use windows_sys::Win32::UI::WindowsAndMessaging::*;

pub type Hwnd = isize; // HWND as a plain integer so it can cross threads.

fn h(x: Hwnd) -> HWND {
    x as HWND
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(Some(0)).collect()
}

fn find(parent: Hwnd, after: Hwnd, class: &str) -> Hwnd {
    let c = wide(class);
    unsafe { FindWindowExW(h(parent), h(after), c.as_ptr(), null()) as Hwnd }
}

fn class_name(hwnd: HWND) -> String {
    let mut buf = [0u16; 128];
    let n = unsafe { GetClassNameW(hwnd, buf.as_mut_ptr(), buf.len() as i32) };
    String::from_utf16_lossy(&buf[..n.max(0) as usize])
}

pub fn progman() -> Hwnd {
    find(0, 0, "Progman")
}

pub fn is_window(hwnd: Hwnd) -> bool {
    hwnd != 0 && unsafe { IsWindow(h(hwnd)) != 0 }
}

pub fn parent_of(hwnd: Hwnd) -> Hwnd {
    // GetAncestor(GA_PARENT) reports the real parent even if the style flags drift.
    unsafe { GetAncestor(h(hwnd), GA_PARENT) as Hwnd }
}

/// Where wallpaper windows are attached.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Host {
    /// Progman at the time we attached (changes when Explorer restarts).
    pub progman: Hwnd,
    /// The window our wallpapers become children of.
    pub parent: Hwnd,
    /// Sibling to sit directly below (the icon layer), or 0 for "top of parent".
    pub insert_after: Hwnd,
}

/// Locate (and if needed, ask Explorer to create) the layer behind the desktop icons.
pub fn find_host() -> Option<Host> {
    let progman = progman();
    if progman == 0 {
        return None; // Explorer isn't running (yet).
    }
    unsafe {
        let mut result = 0usize;
        SendMessageTimeoutW(h(progman), 0x052C, 0xD, 0x1, SMTO_NORMAL, 1000, &mut result);
        SendMessageTimeoutW(h(progman), 0x052C, 0, 0, SMTO_NORMAL, 1000, &mut result);
    }

    // Raised desktop (24H2+): icons and wallpaper are children of Progman.
    let defview = find(progman, 0, "SHELLDLL_DefView");
    if defview != 0 {
        let worker = find(progman, 0, "WorkerW");
        if worker != 0 {
            return Some(Host { progman, parent: progman, insert_after: defview });
        }
    }

    // Classic: find the top-level window that holds the icons; the WorkerW after it is ours.
    struct Search {
        worker: Hwnd,
    }
    unsafe extern "system" fn each(hwnd: HWND, lp: LPARAM) -> BOOL {
        let s = &mut *(lp as *mut Search);
        if find(hwnd as Hwnd, 0, "SHELLDLL_DefView") != 0 {
            s.worker = find(0, hwnd as Hwnd, "WorkerW");
        }
        TRUE
    }
    let mut s = Search { worker: 0 };
    unsafe { EnumWindows(Some(each), &mut s as *mut _ as LPARAM) };
    if s.worker != 0 {
        return Some(Host { progman, parent: s.worker, insert_after: 0 });
    }
    // Last resort: Progman itself.
    Some(Host { progman, parent: progman, insert_after: defview })
}

/// Make `hwnd` a borderless, non-activating child of the desktop layer covering `rect`
/// (rect in virtual-screen physical pixels).
pub fn attach(hwnd: Hwnd, host: &Host, rect: RECT) -> bool {
    unsafe {
        let w = h(hwnd);
        let style = GetWindowLongPtrW(w, GWL_STYLE) as u32;
        let style = (style
            & !(WS_POPUP | WS_CAPTION | WS_THICKFRAME | WS_SYSMENU | WS_MINIMIZEBOX | WS_MAXIMIZEBOX))
            | WS_CHILD;
        SetWindowLongPtrW(w, GWL_STYLE, style as isize);
        let ex = GetWindowLongPtrW(w, GWL_EXSTYLE) as u32;
        let ex = (ex & !WS_EX_APPWINDOW) | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE;
        SetWindowLongPtrW(w, GWL_EXSTYLE, ex as isize);

        SetParent(w, h(host.parent));
        place(hwnd, host, rect)
    }
}

/// Position an attached window over `rect` and fix its Z-order below the icons.
pub fn place(hwnd: Hwnd, host: &Host, rect: RECT) -> bool {
    unsafe {
        // Screen coordinates → parent's client coordinates.
        let mut pts = [POINT { x: rect.left, y: rect.top }, POINT { x: rect.right, y: rect.bottom }];
        MapWindowPoints(std::ptr::null_mut(), h(host.parent), pts.as_mut_ptr(), 2);
        let after = if host.insert_after != 0 { h(host.insert_after) } else { HWND_TOP };
        SetWindowPos(
            h(hwnd),
            after,
            pts[0].x,
            pts[0].y,
            pts[1].x - pts[0].x,
            pts[1].y - pts[0].y,
            SWP_NOACTIVATE | SWP_FRAMECHANGED | SWP_SHOWWINDOW,
        ) != 0
    }
}

/// Keep `hwnd` below the icon layer. Something (WebView2 start-up, Explorer refreshes)
/// can raise it above the icons; this puts it back. Cheap when already correct.
pub fn ensure_below_icons(hwnd: Hwnd, host: &Host) {
    if host.insert_after == 0 {
        return; // classic layout: we live in our own WorkerW, nothing to order against
    }
    unsafe {
        let mut above = GetWindow(h(host.insert_after), GW_HWNDPREV);
        while !above.is_null() {
            if above as Hwnd == hwnd {
                SetWindowPos(
                    h(hwnd),
                    h(host.insert_after),
                    0, 0, 0, 0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
                );
                return;
            }
            above = GetWindow(above, GW_HWNDPREV);
        }
    }
}

/// All monitors, as rectangles in virtual-screen physical pixels, in a stable order.
pub fn monitors() -> Vec<RECT> {
    unsafe extern "system" fn each(m: HMONITOR, _: HDC, _: *mut RECT, lp: LPARAM) -> BOOL {
        let list = &mut *(lp as *mut Vec<RECT>);
        let mut info: MONITORINFO = std::mem::zeroed();
        info.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
        if GetMonitorInfoW(m, &mut info) != 0 {
            list.push(info.rcMonitor);
        }
        TRUE
    }
    let mut list: Vec<RECT> = Vec::new();
    unsafe { EnumDisplayMonitors(std::ptr::null_mut(), null(), Some(each), &mut list as *mut _ as LPARAM) };
    list.sort_by_key(|r| (r.left, r.top));
    list
}

fn monitor_rect_of(hwnd: HWND) -> Option<RECT> {
    unsafe {
        let m = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONULL);
        if m.is_null() {
            return None;
        }
        let mut info: MONITORINFO = std::mem::zeroed();
        info.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
        (GetMonitorInfoW(m, &mut info) != 0).then_some(info.rcMonitor)
    }
}

fn same(a: &RECT, b: &RECT) -> bool {
    a.left == b.left && a.top == b.top && a.right == b.right && a.bottom == b.bottom
}

/// For each monitor in `mons`, whether a fullscreen app or game is on it.
pub fn fullscreen_monitors(mons: &[RECT]) -> Vec<bool> {
    struct Scan<'a> {
        mons: &'a [RECT],
        hit: Vec<bool>,
        own_pid: u32,
    }
    unsafe extern "system" fn each(hwnd: HWND, lp: LPARAM) -> BOOL {
        let s = &mut *(lp as *mut Scan);
        if IsWindowVisible(hwnd) == 0 || IsIconic(hwnd) != 0 {
            return TRUE;
        }
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, &mut pid);
        if pid == s.own_pid {
            return TRUE;
        }
        let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32;
        // Overlays (e.g. GPU overlays), tool windows and click-through layers don't count.
        if ex & (WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_TRANSPARENT) != 0 {
            return TRUE;
        }
        let mut cloaked = 0u32;
        DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED as u32, &mut cloaked as *mut _ as *mut _, 4);
        if cloaked != 0 {
            return TRUE;
        }
        let style = GetWindowLongPtrW(hwnd, GWL_STYLE) as u32;
        // A normal maximized window with a title bar isn't "fullscreen" (matters with an
        // auto-hiding taskbar, where maximized windows also cover the whole monitor).
        if IsZoomed(hwnd) != 0 && style & WS_CAPTION == WS_CAPTION {
            return TRUE;
        }
        let class = class_name(hwnd);
        if matches!(
            class.as_str(),
            "Progman" | "WorkerW" | "Shell_TrayWnd" | "Shell_SecondaryTrayWnd"
                | "Windows.UI.Core.CoreWindow" | "XamlExplorerHostIslandWindow"
        ) {
            return TRUE;
        }
        let mut r: RECT = std::mem::zeroed();
        if GetWindowRect(hwnd, &mut r) == 0 {
            return TRUE;
        }
        for (i, m) in s.mons.iter().enumerate() {
            if r.left <= m.left && r.top <= m.top && r.right >= m.right && r.bottom >= m.bottom {
                s.hit[i] = true;
            }
        }
        TRUE
    }

    let mut scan = Scan { mons, hit: vec![false; mons.len()], own_pid: std::process::id() };
    unsafe {
        EnumWindows(Some(each), &mut scan as *mut _ as LPARAM);

        // Exclusive-fullscreen Direct3D games: Windows tells us directly.
        let mut state = 0;
        if SHQueryUserNotificationState(&mut state) == 0 && state == QUNS_RUNNING_D3D_FULL_SCREEN {
            if let Some(r) = monitor_rect_of(GetForegroundWindow()) {
                for (i, m) in mons.iter().enumerate() {
                    if same(m, &r) {
                        scan.hit[i] = true;
                    }
                }
            }
        }
    }
    scan.hit
}

pub fn rects_equal(a: &[RECT], b: &[RECT]) -> bool {
    a.len() == b.len() && a.iter().zip(b).all(|(x, y)| same(x, y))
}
