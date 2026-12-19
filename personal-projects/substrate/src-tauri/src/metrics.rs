//! System metrics for widgets, sampled once a second and broadcast as `substrate:metrics`.
//! Sampling only happens while at least one widget wants metrics and a wallpaper is running
//! (not paused), so it costs nothing while gaming or with no metric widgets on screen.
//!
//! CPU/RAM come from Windows directly; GPU usage/temperature/VRAM from NVIDIA's NVML
//! (part of the driver, no admin needed); CPU temperature from the PawnIO helper (sensors.rs).

use crate::AppState;
use serde::Serialize;
use std::sync::atomic::Ordering;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};
use windows_sys::Win32::Foundation::FILETIME;
use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
use windows_sys::Win32::Storage::FileSystem::{GetDiskFreeSpaceExW, GetDriveTypeW, GetLogicalDrives};
use windows_sys::Win32::System::Threading::GetSystemTimes;
use windows_sys::Win32::System::SystemInformation::GetTickCount64;
use windows_sys::Win32::NetworkManagement::IpHelper::{FreeMibTable, GetIfTable2, MIB_IF_TABLE2};

const DRIVE_FIXED: u32 = 3;

#[derive(Serialize, Default, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Metrics {
    pub cpu_usage: Option<f32>,
    pub ram_used_gb: Option<f32>,
    pub ram_total_gb: Option<f32>,
    pub ram_usage: Option<f32>,
    pub gpu_usage: Option<u32>,
    pub gpu_temp: Option<u32>,
    pub vram_used_gb: Option<f32>,
    pub vram_total_gb: Option<f32>,
    pub cpu_temp: Option<i64>,
    /// "on" | "off" (not set up) | "starting" — lets the widget offer the enable button.
    pub cpu_temp_status: &'static str,
    /// Fixed (internal) drives, e.g. C: and D:.
    pub drives: Vec<Drive>,
    /// Seconds since Windows started.
    pub uptime_secs: u64,
    /// Network throughput over the last second (all physical adapters together).
    pub net: Option<Net>,
    /// What Substrate itself uses (only while an app_usage module is shown).
    pub app: Option<crate::app_usage::AppUsage>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Net {
    pub down_bps: f64,
    pub up_bps: f64,
    /// "ethernet", "wifi" or "net": the busiest adapter's kind.
    pub kind: &'static str,
}

/// Bytes received/sent so far on physical, connected adapters (no loopback, virtual or filter
/// interfaces, which would count the same traffic twice), and the busiest one's kind.
fn net_totals() -> Option<(u64, u64, &'static str)> {
    unsafe {
        let mut table: *mut MIB_IF_TABLE2 = std::ptr::null_mut();
        if GetIfTable2(&mut table) != 0 || table.is_null() {
            return None;
        }
        let n = (*table).NumEntries as usize;
        let rows = std::slice::from_raw_parts((*table).Table.as_ptr(), n);
        let (mut rx, mut tx, mut best, mut kind) = (0u64, 0u64, 0u64, "net");
        for r in rows {
            let flags = r.InterfaceAndOperStatusFlags._bitfield;
            let hardware = flags & 0x1 != 0;
            let filter = flags & 0x2 != 0;
            if !hardware || filter || r.OperStatus != 1 || r.Type == 24 {
                continue;
            }
            rx += r.InOctets;
            tx += r.OutOctets;
            if r.InOctets + r.OutOctets > best {
                best = r.InOctets + r.OutOctets;
                kind = match r.Type { 6 => "ethernet", 71 => "wifi", _ => "net" };
            }
        }
        FreeMibTable(table as *const _);
        Some((rx, tx, kind))
    }
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Drive {
    /// Drive letter with colon, e.g. "C:".
    pub name: String,
    pub used_gb: f32,
    pub total_gb: f32,
}

/// Space used on every fixed drive (internal disks; not USB sticks, network or optical).
fn drives() -> Vec<Drive> {
    let mask = unsafe { GetLogicalDrives() };
    (0..26u32)
        .filter(|i| mask & (1 << i) != 0)
        .filter_map(|i| {
            let letter = (b'A' + i as u8) as char;
            let root: Vec<u16> = format!("{letter}:\\\0").encode_utf16().collect();
            if unsafe { GetDriveTypeW(root.as_ptr()) } != DRIVE_FIXED {
                return None;
            }
            let (mut free_caller, mut total, mut free) = (0u64, 0u64, 0u64);
            let ok = unsafe { GetDiskFreeSpaceExW(root.as_ptr(), &mut free_caller, &mut total, &mut free) };
            (ok != 0 && total > 0).then(|| Drive {
                name: format!("{letter}:"),
                used_gb: (total - free) as f32 / 1_073_741_824.0,
                total_gb: total as f32 / 1_073_741_824.0,
            })
        })
        .collect()
}

fn ft(t: FILETIME) -> u64 {
    ((t.dwHighDateTime as u64) << 32) | t.dwLowDateTime as u64
}

fn system_times() -> Option<(u64, u64)> {
    let mut idle = FILETIME { dwLowDateTime: 0, dwHighDateTime: 0 };
    let (mut kernel, mut user) = (idle, idle);
    let ok = unsafe { GetSystemTimes(&mut idle, &mut kernel, &mut user) };
    // kernel time includes idle time
    (ok != 0).then(|| (ft(idle), ft(kernel) + ft(user)))
}

pub fn spawn(app: AppHandle) {
    std::thread::Builder::new()
        .name("substrate-metrics".into())
        .spawn(move || {
            let mut nvml = None;
            let mut nvml_tried = false;
            let mut last = system_times();
            let mut helper_started = false;
            let mut missing = 0u32;
            let mut disks: Vec<Drive> = Vec::new();
            let mut tick = 0u64;
            let mut net_last: Option<(u64, u64, std::time::Instant)> = None;
            let mut sampler: Option<crate::app_usage::Sampler> = None;
            loop {
                std::thread::sleep(Duration::from_secs(1));
                let state = app.state::<AppState>();
                let wanted = state.metrics_wanted.lock().map(|m| m.values().any(|&w| w)).unwrap_or(false);
                if !wanted || state.all_paused.load(Ordering::SeqCst) {
                    last = None;
                    net_last = None;
                    continue;
                }
                let mut m = Metrics::default();
                m.uptime_secs = unsafe { GetTickCount64() } / 1000;
                if let Some((rx, tx, kind)) = net_totals() {
                    let at = std::time::Instant::now();
                    if let Some((rx0, tx0, t0)) = net_last {
                        let dt = at.duration_since(t0).as_secs_f64().max(0.001);
                        m.net = Some(Net {
                            down_bps: rx.saturating_sub(rx0) as f64 / dt,
                            up_bps: tx.saturating_sub(tx0) as f64 / dt,
                            kind,
                        });
                    }
                    net_last = Some((rx, tx, at));
                }

                // CPU usage from the change in system times since last sample.
                let now = system_times();
                let mut system_delta = None;
                if let (Some((i0, t0)), Some((i1, t1))) = (last, now) {
                    let total = t1.saturating_sub(t0);
                    system_delta = Some(total);
                    if total > 0 {
                        m.cpu_usage = Some(100.0 * (1.0 - (i1.saturating_sub(i0)) as f32 / total as f32));
                    }
                }
                last = now;

                let app_wanted = state.app_metrics_wanted.lock().map(|m| m.values().any(|&w| w)).unwrap_or(false);
                if app_wanted {
                    let mut usage = sampler.get_or_insert_with(crate::app_usage::Sampler::new).sample(system_delta);
                    if let Ok(walls) = state.walls.lock() {
                        let mut list: Vec<_> = walls
                            .iter()
                            .map(|(label, w)| crate::app_usage::WallState { label: label.clone(), paused: w.paused })
                            .collect();
                        list.sort_by(|a, b| a.label.cmp(&b.label));
                        usage.walls = list;
                    }
                    m.app = Some(usage);
                } else {
                    sampler = None;
                }

                let mut mem: MEMORYSTATUSEX = unsafe { std::mem::zeroed() };
                mem.dwLength = std::mem::size_of::<MEMORYSTATUSEX>() as u32;
                if unsafe { GlobalMemoryStatusEx(&mut mem) } != 0 {
                    let gb = |b: u64| b as f32 / 1_073_741_824.0;
                    m.ram_total_gb = Some(gb(mem.ullTotalPhys));
                    m.ram_used_gb = Some(gb(mem.ullTotalPhys - mem.ullAvailPhys));
                    m.ram_usage = Some(mem.dwMemoryLoad as f32);
                }

                if !nvml_tried {
                    nvml_tried = true;
                    nvml = nvml_wrapper::Nvml::init().ok();
                }
                if let Some(n) = &nvml {
                    if let Ok(dev) = n.device_by_index(0) {
                        m.gpu_usage = dev.utilization_rates().ok().map(|u| u.gpu);
                        m.gpu_temp = dev
                            .temperature(nvml_wrapper::enum_wrappers::device::TemperatureSensor::Gpu)
                            .ok();
                        if let Ok(mi) = dev.memory_info() {
                            m.vram_used_gb = Some(mi.used as f32 / 1_073_741_824.0);
                            m.vram_total_gb = Some(mi.total as f32 / 1_073_741_824.0);
                        }
                    }
                }

                m.cpu_temp_status = if crate::sensors::enabled() { "on" } else { "off" };
                if m.cpu_temp_status == "on" {
                    // Start the helper once; if readings stop for ~15 s, try once more.
                    if !helper_started || missing >= 15 {
                        helper_started = true;
                        missing = 0;
                        crate::sensors::start_helper();
                    }
                    let path = crate::sensors::reading_path();
                    let fresh = std::fs::metadata(&path)
                        .and_then(|md| md.modified())
                        .map(|t| t.elapsed().map(|e| e < Duration::from_secs(5)).unwrap_or(false))
                        .unwrap_or(false);
                    m.cpu_temp = fresh
                        .then(|| std::fs::read_to_string(&path).ok())
                        .flatten()
                        .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
                        .and_then(|v| v["cpuTemp"].as_i64());
                    if m.cpu_temp.is_none() {
                        m.cpu_temp_status = "starting";
                        missing += 1;
                    } else {
                        missing = 0;
                    }
                }
                // Disk space changes slowly: re-read every 10 s.
                if tick % 10 == 0 {
                    disks = drives();
                }
                tick += 1;
                m.drives = disks.clone();

                let _ = app.emit("substrate:metrics", m);
            }
        })
        .expect("failed to start metrics thread");
}
