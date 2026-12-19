//! What Substrate itself costs the machine (the app_usage module): this process plus every
//! process under it (WebView2's browser, GPU and renderer processes do the actual drawing).
//!
//!   cpu   share of all cores (same scale as the diagnostics cpu reading)
//!   ram   private memory, summed
//!   gpu   the busiest GPU engine's utilisation from our processes, like Task Manager's GPU column
//!   vram  dedicated GPU memory our processes hold
//!
//! GPU numbers come from Windows' "GPU Engine" / "GPU Process Memory" performance counters
//! (any GPU brand). Sampled from the metrics thread, only while an app_usage module is shown.

use serde::Serialize;
use std::collections::{HashMap, HashSet};
use windows_sys::Win32::Foundation::{CloseHandle, FILETIME, INVALID_HANDLE_VALUE};
use windows_sys::Win32::System::Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS};
use windows_sys::Win32::System::Performance::{
    PdhAddEnglishCounterW, PdhCloseQuery, PdhCollectQueryData, PdhGetFormattedCounterArrayW, PdhOpenQueryW, PDH_FMT_COUNTERVALUE_ITEM_W,
    PDH_FMT_DOUBLE, PDH_MORE_DATA,
};
use windows_sys::Win32::System::ProcessStatus::{K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS, PROCESS_MEMORY_COUNTERS_EX};
use windows_sys::Win32::System::Threading::{GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};

#[derive(Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct AppUsage {
    pub cpu: Option<f32>,
    pub ram_mb: Option<f32>,
    pub gpu: Option<f32>,
    pub vram_mb: Option<f32>,
    /// How many processes are ours (the app + its WebView2 processes).
    pub processes: u32,
    /// Each wallpaper window: running or paused.
    pub walls: Vec<WallState>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct WallState {
    pub label: String,
    pub paused: bool,
}

pub struct Sampler {
    cpu_last: HashMap<u32, u64>,
    query: isize,
    engine: isize,
    memory: isize,
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

fn ft(t: FILETIME) -> u64 {
    ((t.dwHighDateTime as u64) << 32) | t.dwLowDateTime as u64
}

/// Our process and everything started under it (any depth).
fn our_processes() -> HashSet<u32> {
    let me = std::process::id();
    let mut parent: Vec<(u32, u32)> = Vec::new();
    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snap == INVALID_HANDLE_VALUE {
            return HashSet::from([me]);
        }
        let mut e: PROCESSENTRY32W = std::mem::zeroed();
        e.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        if Process32FirstW(snap, &mut e) != 0 {
            loop {
                parent.push((e.th32ProcessID, e.th32ParentProcessID));
                if Process32NextW(snap, &mut e) == 0 {
                    break;
                }
            }
        }
        CloseHandle(snap);
    }
    let mut ours = HashSet::from([me]);
    loop {
        let before = ours.len();
        for &(pid, ppid) in &parent {
            if ours.contains(&ppid) && pid != 0 {
                ours.insert(pid);
            }
        }
        if ours.len() == before {
            return ours;
        }
    }
}

/// "pid_1234_luid_..." → 1234
fn pid_of(instance: &str) -> Option<u32> {
    instance.strip_prefix("pid_")?.split('_').next()?.parse().ok()
}

/// Every instance of a wildcard counter: (instance name, value).
fn read_array(counter: isize) -> Vec<(String, f64)> {
    unsafe {
        let (mut size, mut count) = (0u32, 0u32);
        if PdhGetFormattedCounterArrayW(counter, PDH_FMT_DOUBLE, &mut size, &mut count, std::ptr::null_mut()) != PDH_MORE_DATA {
            return Vec::new();
        }
        // u64 storage keeps the items aligned.
        let mut buf = vec![0u64; (size as usize).div_ceil(8)];
        let items = buf.as_mut_ptr() as *mut PDH_FMT_COUNTERVALUE_ITEM_W;
        if PdhGetFormattedCounterArrayW(counter, PDH_FMT_DOUBLE, &mut size, &mut count, items) != 0 {
            return Vec::new();
        }
        std::slice::from_raw_parts(items, count as usize)
            .iter()
            .filter(|i| i.FmtValue.CStatus == 0 && !i.szName.is_null())
            .map(|i| {
                let mut n = 0;
                while *i.szName.add(n) != 0 {
                    n += 1;
                }
                (String::from_utf16_lossy(std::slice::from_raw_parts(i.szName, n)), i.FmtValue.Anonymous.doubleValue)
            })
            .collect()
    }
}

impl Sampler {
    pub fn new() -> Self {
        let mut s = Sampler { cpu_last: HashMap::new(), query: 0, engine: 0, memory: 0 };
        unsafe {
            if PdhOpenQueryW(std::ptr::null(), 0, &mut s.query) == 0 {
                PdhAddEnglishCounterW(s.query, wide("\\GPU Engine(*)\\Utilization Percentage").as_ptr(), 0, &mut s.engine);
                PdhAddEnglishCounterW(s.query, wide("\\GPU Process Memory(*)\\Dedicated Usage").as_ptr(), 0, &mut s.memory);
                PdhCollectQueryData(s.query);
            } else {
                s.query = 0;
            }
        }
        s
    }

    /// One sample. `system_delta`: all cores' time (100 ns units) since the last sample.
    pub fn sample(&mut self, system_delta: Option<u64>) -> AppUsage {
        let ours = our_processes();
        let mut u = AppUsage { processes: ours.len() as u32, ..Default::default() };
        let (mut cpu_delta, mut ram) = (0u64, 0u64);
        let mut now_times = HashMap::new();
        for &pid in &ours {
            unsafe {
                let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
                if h.is_null() {
                    continue;
                }
                let z = FILETIME { dwLowDateTime: 0, dwHighDateTime: 0 };
                let (mut c, mut e, mut k, mut us) = (z, z, z, z);
                if GetProcessTimes(h, &mut c, &mut e, &mut k, &mut us) != 0 {
                    let t = ft(k) + ft(us);
                    if let Some(prev) = self.cpu_last.get(&pid) {
                        cpu_delta += t.saturating_sub(*prev);
                    }
                    now_times.insert(pid, t);
                }
                let mut mem: PROCESS_MEMORY_COUNTERS_EX = std::mem::zeroed();
                mem.cb = std::mem::size_of::<PROCESS_MEMORY_COUNTERS_EX>() as u32;
                if K32GetProcessMemoryInfo(h, &mut mem as *mut _ as *mut PROCESS_MEMORY_COUNTERS, mem.cb) != 0 {
                    ram += mem.PrivateUsage as u64;
                }
                CloseHandle(h);
            }
        }
        let first = self.cpu_last.is_empty();
        self.cpu_last = now_times;
        if let Some(total) = system_delta.filter(|&t| t > 0 && !first) {
            u.cpu = Some((100.0 * cpu_delta as f64 / total as f64).min(100.0) as f32);
        }
        u.ram_mb = Some(ram as f32 / 1_048_576.0);

        if self.query != 0 && unsafe { PdhCollectQueryData(self.query) } == 0 {
            // GPU: per engine type, our processes' utilisation summed; the busiest type counts.
            let mut by_type: HashMap<String, f64> = HashMap::new();
            for (name, v) in read_array(self.engine) {
                if pid_of(&name).is_some_and(|p| ours.contains(&p)) {
                    let kind = name.rsplit("engtype_").next().unwrap_or("").to_string();
                    *by_type.entry(kind).or_default() += v;
                }
            }
            u.gpu = Some(by_type.values().cloned().fold(0.0, f64::max).min(100.0) as f32);
            let vram: f64 = read_array(self.memory).into_iter().filter(|(n, _)| pid_of(n).is_some_and(|p| ours.contains(&p))).map(|(_, v)| v).sum();
            u.vram_mb = Some((vram / 1_048_576.0) as f32);
        }
        u
    }
}

impl Drop for Sampler {
    fn drop(&mut self) {
        if self.query != 0 {
            unsafe { PdhCloseQuery(self.query) };
        }
    }
}
