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
    EnumDisplayMonitors, GetMonitorInfoW, MapWindowPoints, MonitorFromWindow, ScreenToClient, HDC,
    HMONITOR, MONITORINFO, MONITORINFOEXW, MONITOR_DEFAULTTONULL,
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
pub fn ensure_below_icons(hwnd: Hwnd, host: &Host) -> bool {
    if host.insert_after == 0 {
        return false; // classic layout: we live in our own WorkerW, nothing to order against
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
                return true;
            }
            above = GetWindow(above, GW_HWNDPREV);
        }
    }
    false
}

/// A monitor: its rectangle in virtual-screen physical pixels and a stable name
/// (like `\\.\DISPLAY1`) used as the key for per-monitor settings.
#[derive(Clone)]
pub struct Monitor {
    pub rect: RECT,
    pub key: String,
    /// The part not covered by the taskbar (equals `rect` when the taskbar auto-hides).
    pub work: RECT,
}

/// All monitors, left to right.
pub fn monitors() -> Vec<Monitor> {
    unsafe extern "system" fn each(m: HMONITOR, _: HDC, _: *mut RECT, lp: LPARAM) -> BOOL {
        let list = &mut *(lp as *mut Vec<Monitor>);
        let mut info: MONITORINFOEXW = std::mem::zeroed();
        info.monitorInfo.cbSize = std::mem::size_of::<MONITORINFOEXW>() as u32;
        if GetMonitorInfoW(m, &mut info as *mut _ as *mut MONITORINFO) != 0 {
            let n = info.szDevice.iter().position(|&c| c == 0).unwrap_or(info.szDevice.len());
            list.push(Monitor {
                rect: info.monitorInfo.rcMonitor,
                work: info.monitorInfo.rcWork,
                key: String::from_utf16_lossy(&info.szDevice[..n]),
            });
        }
        TRUE
    }
    let mut list: Vec<Monitor> = Vec::new();
    unsafe { EnumDisplayMonitors(std::ptr::null_mut(), null(), Some(each), &mut list as *mut _ as LPARAM) };
    list.sort_by_key(|m| (m.rect.left, m.rect.top));
    list
}

/// Smallest rectangle containing every monitor (used by span mode).
pub fn bounds(mons: &[Monitor]) -> RECT {
    let mut r = RECT { left: i32::MAX, top: i32::MAX, right: i32::MIN, bottom: i32::MIN };
    for m in mons {
        r.left = r.left.min(m.rect.left);
        r.top = r.top.min(m.rect.top);
        r.right = r.right.max(m.rect.right);
        r.bottom = r.bottom.max(m.rect.bottom);
    }
    r
}

/// Detach from the desktop and float above everything on `rect` ("front mode").
pub fn bring_to_front(hwnd: Hwnd, rect: RECT) {
    unsafe {
        let w = h(hwnd);
        SetParent(w, std::ptr::null_mut());
        let style = GetWindowLongPtrW(w, GWL_STYLE) as u32;
        SetWindowLongPtrW(w, GWL_STYLE, ((style & !WS_CHILD) | WS_POPUP) as isize);
        let ex = GetWindowLongPtrW(w, GWL_EXSTYLE) as u32;
        // Activatable while in front so clicks behave like a normal window.
        SetWindowLongPtrW(w, GWL_EXSTYLE, (ex & !WS_EX_NOACTIVATE) as isize);
        SetWindowPos(
            w,
            HWND_TOPMOST,
            rect.left,
            rect.top,
            rect.right - rect.left,
            rect.bottom - rect.top,
            SWP_FRAMECHANGED | SWP_SHOWWINDOW,
        );
        SetForegroundWindow(w);
    }
}

/// Drop the topmost flag before re-attaching (attach() then makes it a child again).
pub fn leave_front(hwnd: Hwnd) {
    unsafe {
        SetWindowPos(h(hwnd), HWND_NOTOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
    }
}

/// What the cursor is over, for input.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Under {
    /// An app window, the taskbar, ...: not ours.
    Window,
    /// A desktop icon (or its label).
    Icon,
    /// Bare desktop: the wallpaper is what you see there.
    Desktop,
}

/// What's at a screen point: an app window, a desktop icon, or bare desktop.
pub fn under(x: i32, y: i32) -> Under {
    unsafe {
        let hit = WindowFromPoint(POINT { x, y });
        if hit.is_null() {
            return Under::Window;
        }
        let root = GetAncestor(hit, GA_ROOT);
        let class = class_name(hit);
        let desktop = matches!(class_name(root).as_str(), "Progman" | "WorkerW")
            && matches!(class.as_str(), "SysListView32" | "SHELLDLL_DefView" | "Progman" | "WorkerW");
        if !desktop {
            Under::Window
        } else if class == "SysListView32" && icons::over_icon(hit, x, y) {
            Under::Icon
        } else {
            Under::Desktop
        }
    }
}

/// Desktop icons, so the cursor over one belongs to the icon, not the wallpaper.
///
/// The icons live in Explorer's list view (another process). Their rectangles are read with
/// LVM_GETITEMRECT through a small buffer in Explorer's memory, and cached: mouse moves only
/// test the cache, it's re-read at most once a second (icons rarely move) and after a click
/// (a drag can move them).
pub mod icons {
    use super::*;
    use std::sync::Mutex;
    use std::time::{Duration, Instant};
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Diagnostics::Debug::{ReadProcessMemory, WriteProcessMemory};
    use windows_sys::Win32::System::Memory::{VirtualAllocEx, VirtualFreeEx, MEM_COMMIT, MEM_RELEASE, MEM_RESERVE, PAGE_READWRITE};
    use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_VM_OPERATION, PROCESS_VM_READ, PROCESS_VM_WRITE};

    const LVM_GETITEMCOUNT: u32 = 0x1004;
    const LVM_GETITEMRECT: u32 = 0x100E;
    const LVIR_BOUNDS: i32 = 0;
    const REFRESH: Duration = Duration::from_millis(1000);
    /// Never wait long on Explorer (it may be busy or hung).
    const TIMEOUT_MS: u32 = 50;

    struct Cache {
        list: Hwnd,
        at: Option<Instant>,
        rects: Vec<RECT>,
    }
    static CACHE: Mutex<Cache> = Mutex::new(Cache { list: 0, at: None, rects: Vec::new() });

    /// Re-read the icons on the next test (after a click: they may have been dragged).
    pub fn invalidate() {
        if let Ok(mut c) = CACHE.lock() {
            c.at = None;
        }
    }

    /// A read from Explorer is under way on this thread.
    static READING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

    /// Is the screen point on an icon (icon + label) of this list view?
    ///
    /// The lock is NEVER held while asking Explorer (v0.14.1): waiting in SendMessageTimeout
    /// lets Windows run the low-level mouse hook on this same thread, the hook asks here
    /// again, and a lock held across the read deadlocked the input thread for good (all
    /// clicks dead until restart). A call that comes in during a read uses the last rects.
    pub fn over_icon(list: HWND, x: i32, y: i32) -> bool {
        use std::sync::atomic::Ordering;
        let stale = {
            let c = CACHE.lock().unwrap_or_else(|e| e.into_inner());
            c.list != list as Hwnd || c.at.map_or(true, |t| t.elapsed() > REFRESH)
        };
        if stale && !READING.swap(true, Ordering::SeqCst) {
            let rects = unsafe { read(list) }.unwrap_or_default();
            READING.store(false, Ordering::SeqCst);
            let mut c = CACHE.lock().unwrap_or_else(|e| e.into_inner());
            c.rects = rects;
            c.list = list as Hwnd;
            c.at = Some(Instant::now());
        }
        let c = CACHE.lock().unwrap_or_else(|e| e.into_inner());
        c.rects.iter().any(|r| x >= r.left && x < r.right && y >= r.top && y < r.bottom)
    }

    /// Every icon's rectangle in screen coordinates.
    unsafe fn read(list: HWND) -> Option<Vec<RECT>> {
        let mut count = 0usize;
        if SendMessageTimeoutW(list, LVM_GETITEMCOUNT, 0, 0, SMTO_ABORTIFHUNG, TIMEOUT_MS, &mut count) == 0 {
            return None;
        }
        let mut pid = 0u32;
        GetWindowThreadProcessId(list, &mut pid);
        let process = OpenProcess(PROCESS_VM_OPERATION | PROCESS_VM_READ | PROCESS_VM_WRITE, 0, pid);
        if process.is_null() {
            return None;
        }
        let size = std::mem::size_of::<RECT>();
        let remote = VirtualAllocEx(process, null(), size, MEM_COMMIT | MEM_RESERVE, PAGE_READWRITE);
        let mut out = Vec::new();
        if !remote.is_null() {
            for i in 0..count.min(2000) {
                // LVM_GETITEMRECT reads which part to measure from the rect's `left`.
                let ask = RECT { left: LVIR_BOUNDS, top: 0, right: 0, bottom: 0 };
                if WriteProcessMemory(process, remote, &ask as *const _ as *const _, size, std::ptr::null_mut()) == 0 {
                    break;
                }
                let mut ok = 0usize;
                if SendMessageTimeoutW(list, LVM_GETITEMRECT, i, remote as LPARAM, SMTO_ABORTIFHUNG, TIMEOUT_MS, &mut ok) == 0 || ok == 0 {
                    continue;
                }
                let mut r: RECT = std::mem::zeroed();
                if ReadProcessMemory(process, remote, &mut r as *mut _ as *mut _, size, std::ptr::null_mut()) != 0 {
                    let mut pts = [POINT { x: r.left, y: r.top }, POINT { x: r.right, y: r.bottom }];
                    MapWindowPoints(list, std::ptr::null_mut(), pts.as_mut_ptr(), 2);
                    out.push(RECT { left: pts[0].x, top: pts[0].y, right: pts[1].x, bottom: pts[1].y });
                }
            }
            VirtualFreeEx(process, remote, 0, MEM_RELEASE);
        }
        CloseHandle(process);
        Some(out)
    }
}

pub fn screen_to_client(hwnd: Hwnd, x: i32, y: i32) -> (i32, i32) {
    let mut p = POINT { x, y };
    unsafe { ScreenToClient(h(hwnd), &mut p) };
    (p.x, p.y)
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
