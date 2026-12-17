//! CPU temperature (Intel), read through the PawnIO driver.
//!
//! Reading CPU temperature on Windows needs a kernel driver and admin rights, so:
//! 1. The user clicks "Enable CPU temperature" once. Substrate relaunches itself with
//!    `--enable-sensors` through a single admin (UAC) prompt. That run installs PawnIO
//!    (signed driver, also used by LibreHardwareMonitor) if needed, and registers a
//!    Task Scheduler task that can start the helper with admin rights *without* prompts.
//! 2. Whenever Substrate runs, it starts that task. The helper (`--sensor-host`) reads the
//!    package temperature once a second and writes it to a small file Substrate reads.
//!    The helper exits on its own when Substrate is no longer running.

use std::path::PathBuf;
use std::time::Duration;
use windows_sys::Win32::Foundation::{CloseHandle, GENERIC_READ, GENERIC_WRITE, HANDLE, INVALID_HANDLE_VALUE};
use windows_sys::Win32::Storage::FileSystem::{CreateFileW, FILE_ATTRIBUTE_NORMAL, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING};
use windows_sys::Win32::System::IO::DeviceIoControl;
use windows_sys::Win32::System::Threading::{CreateMutexW, OpenMutexW};
const SYNCHRONIZE: u32 = 0x0010_0000;

pub const TASK_NAME: &str = "Substrate\\CPU temperature";
const MAIN_MUTEX: &str = "Local\\Substrate.Main";
const HELPER_MUTEX: &str = "Local\\Substrate.SensorHost";
const INTEL_MSR_BIN: &[u8] = include_bytes!("../resources/pawnio/IntelMSR.bin");

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(Some(0)).collect()
}

/// Where the helper writes readings (readable by the non-admin main app).
pub fn reading_path() -> PathBuf {
    let base = std::env::var_os("LOCALAPPDATA").map(PathBuf::from).unwrap_or_else(std::env::temp_dir);
    let dir = base.join("io.github.quisdofeles.substrate");
    let _ = std::fs::create_dir_all(&dir);
    dir.join("cpu-temp.json")
}

/// Called once at start-up by the main app: lets the helper know we're alive.
pub fn mark_main_running() {
    let name = wide(MAIN_MUTEX);
    unsafe { CreateMutexW(std::ptr::null(), 0, name.as_ptr()) }; // leaked on purpose: lives as long as we do
}

fn main_running() -> bool {
    let name = wide(MAIN_MUTEX);
    let h = unsafe { OpenMutexW(SYNCHRONIZE, 0, name.as_ptr()) };
    if h.is_null() {
        return false;
    }
    unsafe { CloseHandle(h) };
    true
}

pub fn pawnio_installed() -> bool {
    open_device().map(|h| unsafe { CloseHandle(h) }).is_some()
        || std::path::Path::new(r"C:\Program Files\PawnIO\PawnIOLib.dll").exists()
}

fn task_exists() -> bool {
    std::process::Command::new("schtasks")
        .args(["/query", "/tn", TASK_NAME])
        .creation_flags_no_window()
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

// 0 = not checked yet, 1 = off, 2 = on. Checked once, then again only after an enable request.
static ENABLED: std::sync::atomic::AtomicU8 = std::sync::atomic::AtomicU8::new(0);

/// Is CPU temperature set up (task registered)? Cheap after the first call.
pub fn enabled() -> bool {
    use std::sync::atomic::Ordering;
    if ENABLED.load(Ordering::Relaxed) == 0 {
        ENABLED.store(if task_exists() { 2 } else { 1 }, Ordering::Relaxed);
    }
    ENABLED.load(Ordering::Relaxed) == 2
}

/// After asking for admin, watch for the task to appear (up to 2 minutes).
pub fn watch_for_enable() {
    std::thread::spawn(|| {
        for _ in 0..60 {
            std::thread::sleep(Duration::from_secs(2));
            if task_exists() {
                ENABLED.store(2, std::sync::atomic::Ordering::Relaxed);
                start_helper();
                return;
            }
        }
    });
}

/// Start the helper (no prompt: the task already has admin rights).
pub fn start_helper() {
    let _ = std::process::Command::new("schtasks")
        .args(["/run", "/tn", TASK_NAME])
        .creation_flags_no_window()
        .output();
}

/// Ask for admin once (UAC) to install PawnIO and register the task.
pub fn request_enable() -> bool {
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_HIDE;
    let exe = std::env::current_exe().unwrap_or_default();
    let verb = wide("runas");
    let file = wide(&exe.to_string_lossy());
    let args = wide("--enable-sensors");
    let r = unsafe {
        ShellExecuteW(std::ptr::null_mut(), verb.as_ptr(), file.as_ptr(), args.as_ptr(), std::ptr::null(), SW_HIDE)
    };
    r as isize > 32
}

/// `substrate.exe --enable-sensors` (runs elevated).
pub fn run_enable() {
    let exe = std::env::current_exe().unwrap_or_default();
    if !pawnio_installed() {
        if let Some(dir) = exe.parent() {
            // Bundled installer: next to the exe in installed builds, or in the source tree in dev.
            let candidates = [
                dir.join("resources").join("pawnio").join("PawnIO_setup.exe"),
                PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources").join("pawnio").join("PawnIO_setup.exe"),
            ];
            if let Some(setup) = candidates.iter().find(|p| p.exists()) {
                let _ = std::process::Command::new(setup).arg("-install").status();
            }
        }
    }
    // The task runs with admin rights, so it must point at a file only admins can change.
    // Substrate itself lives in the user's AppData (anything running as the user could
    // replace it), so copy the helper into Program Files and point the task there.
    // Close a helper left from an earlier setup first, so its file can be replaced.
    // Substrate starts the new one by itself within a few seconds.
    let _ = std::process::Command::new("taskkill")
        .args(["/f", "/im", "substrate-sensors.exe"])
        .creation_flags_no_window()
        .output();
    std::thread::sleep(Duration::from_millis(500));
    let helper = protected_helper(&exe).unwrap_or(exe);
    let tr = format!("\"{}\" --sensor-host", helper.to_string_lossy());
    let _ = std::process::Command::new("schtasks")
        .args(["/create", "/f", "/tn", TASK_NAME, "/tr", &tr, "/sc", "ONCE", "/st", "00:00", "/rl", "HIGHEST", "/it"])
        .creation_flags_no_window()
        .status();
}

/// Copy this exe to %ProgramFiles%\Substrate\substrate-sensors.exe (admin-only folder).
fn protected_helper(exe: &std::path::Path) -> Option<PathBuf> {
    let base = std::env::var_os("ProgramW6432")
        .or_else(|| std::env::var_os("ProgramFiles"))
        .map(PathBuf::from)?;
    let dir = base.join("Substrate");
    std::fs::create_dir_all(&dir).ok()?;
    let dest = dir.join("substrate-sensors.exe");
    if std::fs::copy(exe, &dest).is_err() {
        // A running helper locks the file; it can still be renamed out of the way.
        let old = dir.join(format!("substrate-sensors.old-{}.exe", std::process::id()));
        std::fs::rename(&dest, &old).ok()?;
        std::fs::copy(exe, &dest).ok()?;
        let _ = std::fs::remove_file(&old); // may fail while still running; harmless
    }
    Some(dest)
}

/// `substrate.exe --sensor-host` (runs elevated via the task).
pub fn run_host() {
    let name = wide(HELPER_MUTEX);
    unsafe {
        let m = CreateMutexW(std::ptr::null(), 0, name.as_ptr());
        if m.is_null() || windows_sys::Win32::Foundation::GetLastError() == windows_sys::Win32::Foundation::ERROR_ALREADY_EXISTS {
            return; // already running
        }
    }
    let Some(dev) = open_device() else { return };
    if !load_module(dev) {
        return;
    }
    let path = reading_path();
    // TjMax (usually 100 °C) from IA32_TEMPERATURE_TARGET bits 23:16.
    let tjmax = read_msr(dev, 0x1A2).map(|v| ((v >> 16) & 0xFF) as i64).filter(|&t| t > 0).unwrap_or(100);
    let mut grace = 30; // give the main app time to start
    loop {
        if !main_running() {
            grace -= 1;
            if grace <= 0 {
                break;
            }
        } else {
            grace = 3;
        }
        // IA32_PACKAGE_THERM_STATUS: bits 22:16 = degrees below TjMax.
        if let Some(v) = read_msr(dev, 0x1B1) {
            let below = ((v >> 16) & 0x7F) as i64;
            let celsius = tjmax - below;
            let _ = std::fs::write(&path, format!("{{\"cpuTemp\":{celsius}}}"));
        }
        std::thread::sleep(Duration::from_secs(1));
    }
    let _ = std::fs::remove_file(&path);
    unsafe { CloseHandle(dev) };
}

// --- PawnIO device access (same protocol as LibreHardwareMonitor) ---

const DEVICE_TYPE: u32 = 41_394 << 16;
const IOCTL_LOAD: u32 = DEVICE_TYPE | (0x821 << 2);
const IOCTL_EXEC: u32 = DEVICE_TYPE | (0x841 << 2);

fn open_device() -> Option<HANDLE> {
    let path = wide(r"\\?\GLOBALROOT\Device\PawnIO");
    let h = unsafe {
        CreateFileW(
            path.as_ptr(),
            GENERIC_READ | GENERIC_WRITE,
            FILE_SHARE_READ | FILE_SHARE_WRITE,
            std::ptr::null(),
            OPEN_EXISTING,
            FILE_ATTRIBUTE_NORMAL,
            std::ptr::null_mut(),
        )
    };
    (h != INVALID_HANDLE_VALUE && !h.is_null()).then_some(h)
}

fn load_module(dev: HANDLE) -> bool {
    let mut ret = 0u32;
    unsafe {
        DeviceIoControl(
            dev,
            IOCTL_LOAD,
            INTEL_MSR_BIN.as_ptr() as _,
            INTEL_MSR_BIN.len() as u32,
            std::ptr::null_mut(),
            0,
            &mut ret,
            std::ptr::null_mut(),
        ) != 0
    }
}

fn read_msr(dev: HANDLE, msr: u32) -> Option<u64> {
    let mut input = [0u8; 32 + 8];
    let name = b"ioctl_read_msr";
    input[..name.len()].copy_from_slice(name);
    input[32..40].copy_from_slice(&(msr as u64).to_le_bytes());
    let mut out = [0u8; 8];
    let mut ret = 0u32;
    let ok = unsafe {
        DeviceIoControl(
            dev,
            IOCTL_EXEC,
            input.as_ptr() as _,
            input.len() as u32,
            out.as_mut_ptr() as _,
            out.len() as u32,
            &mut ret,
            std::ptr::null_mut(),
        )
    };
    (ok != 0 && ret >= 8).then(|| u64::from_le_bytes(out))
}

trait NoWindow {
    fn creation_flags_no_window(&mut self) -> &mut Self;
}
impl NoWindow for std::process::Command {
    fn creation_flags_no_window(&mut self) -> &mut Self {
        use std::os::windows::process::CommandExt;
        self.creation_flags(0x0800_0000) // CREATE_NO_WINDOW
    }
}
