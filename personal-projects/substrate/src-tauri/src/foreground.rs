//! Bring Substrate's own dialogs (like the file picker) to the front.
//!
//! Clicks on the wallpaper are forwarded from the desktop, so Windows doesn't consider
//! Substrate the "active" app and would open the picker behind other windows (or only
//! flash it in the taskbar). We watch for the dialog to appear and hand it the focus.

use std::time::{Duration, Instant};
use windows_sys::Win32::Foundation::{BOOL, HWND, LPARAM, TRUE};
use windows_sys::Win32::System::Threading::GetCurrentThreadId;
use windows_sys::Win32::UI::WindowsAndMessaging::*;

pub fn allow() {
    std::thread::spawn(|| {
        let start = Instant::now();
        while start.elapsed() < Duration::from_secs(5) {
            if let Some(dialog) = find_own_dialog() {
                force(dialog);
                return;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    });
}

fn find_own_dialog() -> Option<HWND> {
    unsafe extern "system" fn each(hwnd: HWND, lp: LPARAM) -> BOOL {
        let out = &mut *(lp as *mut HWND);
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, &mut pid);
        if pid == std::process::id() && IsWindowVisible(hwnd) != 0 {
            let mut buf = [0u16; 16];
            let n = GetClassNameW(hwnd, buf.as_mut_ptr(), 16);
            if String::from_utf16_lossy(&buf[..n.max(0) as usize]) == "#32770" {
                *out = hwnd;
                return 0;
            }
        }
        TRUE
    }
    let mut found: HWND = std::ptr::null_mut();
    unsafe { EnumWindows(Some(each), &mut found as *mut _ as LPARAM) };
    (!found.is_null()).then_some(found)
}

pub fn force(hwnd: HWND) {
    unsafe {
        let fg = GetForegroundWindow();
        let fg_thread = GetWindowThreadProcessId(fg, std::ptr::null_mut());
        let me = GetCurrentThreadId();
        let target_thread = GetWindowThreadProcessId(hwnd, std::ptr::null_mut());
        windows_sys::Win32::System::Threading::AttachThreadInput(me, fg_thread, 1);
        windows_sys::Win32::System::Threading::AttachThreadInput(me, target_thread, 1);
        BringWindowToTop(hwnd);
        SetForegroundWindow(hwnd);
        windows_sys::Win32::System::Threading::AttachThreadInput(me, target_thread, 0);
        windows_sys::Win32::System::Threading::AttachThreadInput(me, fg_thread, 0);
    }
}
