// Map tiles for the built-in Earth (v0.16): the `tile` protocol serves
// http://tile.localhost/<layer>/<z>/<y>/<x> from a cache on disk, downloading a tile the first
// time it's asked for. Only what's on screen is ever asked for (no prefetching), and the cache
// is capped (the oldest-used tiles go first), so revisiting a place is instant and works offline.
//
// Layers (free, no account or key):
//   day   — EOxCloudless 2024 (Sentinel-2, 10 m), CC BY-NC-SA 4.0, credit shown on screen.
//   night — NASA GIBS VIIRS Black Marble 2016 (500 m, z ≤ 8).
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime};

use serde::Serialize;
use tauri::http::{Request, Response};

static DIR: OnceLock<PathBuf> = OnceLock::new();
/// Bytes on disk (worked out once at start, then kept up to date).
static CACHE_BYTES: AtomicU64 = AtomicU64::new(0);
static CACHE_FILES: AtomicU64 = AtomicU64::new(0);
/// Since the app started.
static DOWNLOADED: AtomicU64 = AtomicU64::new(0);
static DOWNLOADS: AtomicU64 = AtomicU64::new(0);
static HITS: AtomicU64 = AtomicU64::new(0);
static CAP_MB: AtomicU64 = AtomicU64::new(1024);
/// Tiles being downloaded right now (two windows asking for the same one download it once).
static INFLIGHT: Mutex<Option<HashSet<String>>> = Mutex::new(None);
/// Tiles that failed lately: not asked again for a minute (offline, or no such tile).
static FAILED: Mutex<Option<HashMap<String, Instant>>> = Mutex::new(None);
static EVICTING: Mutex<()> = Mutex::new(());

struct Layer {
    name: &'static str,
    ext: &'static str,
    mime: &'static str,
    max_z: u32,
    url: fn(u32, u32, u32) -> String,
}

const LAYERS: &[Layer] = &[
    Layer {
        name: "day",
        ext: "jpg",
        mime: "image/jpeg",
        max_z: 14,
        url: |z, y, x| format!("https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2024_3857/default/g/{z}/{y}/{x}.jpg"),
    },
    Layer {
        name: "night",
        ext: "png",
        mime: "image/png",
        max_z: 8,
        url: |z, y, x| {
            format!("https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/VIIRS_Black_Marble/default/2016-01-01/GoogleMapsCompatible_Level8/{z}/{y}/{x}.png")
        },
    },
];

/// Call once at start: where the cache lives, and how big it is now (counted in the background).
pub fn init(dir: PathBuf) {
    let _ = std::fs::create_dir_all(&dir);
    let _ = DIR.set(dir.clone());
    std::thread::spawn(move || {
        let (mut bytes, mut files) = (0u64, 0u64);
        walk(&dir, &mut |_, len, _| {
            bytes += len;
            files += 1;
        });
        CACHE_BYTES.fetch_add(bytes, Ordering::Relaxed);
        CACHE_FILES.fetch_add(files, Ordering::Relaxed);
        evict_if_needed();
    });
}

fn walk(dir: &Path, f: &mut dyn FnMut(&Path, u64, SystemTime)) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    for e in rd.flatten() {
        let p = e.path();
        let Ok(m) = e.metadata() else { continue };
        if m.is_dir() {
            walk(&p, f);
        } else if m.is_file() {
            f(&p, m.len(), m.modified().unwrap_or(SystemTime::UNIX_EPOCH));
        }
    }
}

/// Over the cap: delete the least recently used tiles down to 90% of it.
fn evict_if_needed() {
    let cap = CAP_MB.load(Ordering::Relaxed) * 1024 * 1024;
    if CACHE_BYTES.load(Ordering::Relaxed) <= cap {
        return;
    }
    let Ok(_one) = EVICTING.try_lock() else { return };
    let Some(dir) = DIR.get() else { return };
    let mut all: Vec<(PathBuf, u64, SystemTime)> = Vec::new();
    walk(dir, &mut |p, len, t| all.push((p.to_path_buf(), len, t)));
    all.sort_by_key(|a| a.2);
    let goal = cap / 10 * 9;
    for (p, len, _) in all {
        if CACHE_BYTES.load(Ordering::Relaxed) <= goal {
            break;
        }
        if std::fs::remove_file(&p).is_ok() {
            CACHE_BYTES.fetch_sub(len.min(CACHE_BYTES.load(Ordering::Relaxed)), Ordering::Relaxed);
            CACHE_FILES.fetch_sub(1.min(CACHE_FILES.load(Ordering::Relaxed)), Ordering::Relaxed);
        }
    }
}

fn agent() -> &'static ureq::Agent {
    static A: OnceLock<ureq::Agent> = OnceLock::new();
    A.get_or_init(|| {
        ureq::Agent::config_builder()
            .timeout_global(Some(Duration::from_secs(20)))
            .user_agent("substrate-wallpaper")
            .build()
            .into()
    })
}

fn download(url: &str) -> Option<Vec<u8>> {
    let mut res = agent().get(url).call().ok()?;
    if res.status() != 200 {
        return None;
    }
    let bytes = res.body_mut().with_config().limit(8 * 1024 * 1024).read_to_vec().ok()?;
    if bytes.len() < 64 {
        return None;
    }
    Some(bytes)
}

fn get(layer: &Layer, z: u32, y: u32, x: u32) -> Option<Vec<u8>> {
    let dir = DIR.get()?;
    let path = dir.join(layer.name).join(z.to_string()).join(y.to_string()).join(format!("{x}.{}", layer.ext));
    let key = format!("{}/{z}/{y}/{x}", layer.name);
    // Cached: mark it used (eviction goes by this time) and serve it.
    let read = |path: &Path| {
        let b = std::fs::read(path).ok()?;
        if let Ok(f) = std::fs::File::options().write(true).open(path) {
            let _ = f.set_modified(SystemTime::now());
        }
        HITS.fetch_add(1, Ordering::Relaxed);
        Some(b)
    };
    if let Some(b) = read(&path) {
        return Some(b);
    }
    if let Some(t) = FAILED.lock().ok()?.get_or_insert_with(HashMap::new).get(&key) {
        if t.elapsed() < Duration::from_secs(60) {
            return None;
        }
    }
    // Someone else is downloading it: wait for them.
    let mine = INFLIGHT.lock().ok()?.get_or_insert_with(HashSet::new).insert(key.clone());
    if !mine {
        let start = Instant::now();
        while start.elapsed() < Duration::from_secs(25) {
            std::thread::sleep(Duration::from_millis(60));
            let busy = INFLIGHT.lock().ok()?.as_ref().is_some_and(|s| s.contains(&key));
            if !busy {
                break;
            }
        }
        return read(&path);
    }
    let got = download(&(layer.url)(z, y, x));
    if let Some(b) = &got {
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let tmp = path.with_extension("part");
        if std::fs::write(&tmp, b).is_ok() && std::fs::rename(&tmp, &path).is_ok() {
            CACHE_BYTES.fetch_add(b.len() as u64, Ordering::Relaxed);
            CACHE_FILES.fetch_add(1, Ordering::Relaxed);
        }
        DOWNLOADED.fetch_add(b.len() as u64, Ordering::Relaxed);
        DOWNLOADS.fetch_add(1, Ordering::Relaxed);
    } else if let Ok(mut f) = FAILED.lock() {
        f.get_or_insert_with(HashMap::new).insert(key.clone(), Instant::now());
    }
    if let Ok(mut s) = INFLIGHT.lock() {
        if let Some(s) = s.as_mut() {
            s.remove(&key);
        }
    }
    if got.is_some() {
        evict_if_needed();
    }
    got
}

/// The `tile` protocol (served off the UI thread, see lib.rs).
pub fn serve(request: Request<Vec<u8>>) -> Response<Vec<u8>> {
    let fail = |status: u16| {
        Response::builder()
            .status(status)
            .header("Access-Control-Allow-Origin", "*")
            .body(Vec::new())
            .unwrap()
    };
    let parts: Vec<&str> = request.uri().path().trim_matches('/').split('/').collect();
    let [name, z, y, x] = parts[..] else { return fail(400) };
    let (Ok(z), Ok(y), Ok(x)) = (z.parse::<u32>(), y.parse::<u32>(), x.parse::<u32>()) else { return fail(400) };
    let Some(layer) = LAYERS.iter().find(|l| l.name == name) else { return fail(404) };
    if z > layer.max_z || y >= (1 << z) || x >= (1 << z) {
        return fail(404);
    }
    match get(layer, z, y, x) {
        Some(body) => Response::builder()
            .status(200)
            .header("Content-Type", layer.mime)
            .header("Access-Control-Allow-Origin", "*")
            .header("Cache-Control", "no-store")
            .body(body)
            .unwrap(),
        None => fail(404),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TileStats {
    cache_mb: f64,
    cache_files: u64,
    cap_mb: u64,
    downloaded_mb: f64,
    downloads: u64,
    hits: u64,
}

#[tauri::command]
pub fn tile_stats() -> TileStats {
    let mb = |b: u64| (b as f64 / 1048576.0 * 10.0).round() / 10.0;
    TileStats {
        cache_mb: mb(CACHE_BYTES.load(Ordering::Relaxed)),
        cache_files: CACHE_FILES.load(Ordering::Relaxed),
        cap_mb: CAP_MB.load(Ordering::Relaxed),
        downloaded_mb: mb(DOWNLOADED.load(Ordering::Relaxed)),
        downloads: DOWNLOADS.load(Ordering::Relaxed),
        hits: HITS.load(Ordering::Relaxed),
    }
}

/// The Earth's `// cache` setting (MB).
#[tauri::command]
pub fn set_tile_cap(mb: u64) {
    CAP_MB.store(mb.clamp(64, 16384), Ordering::Relaxed);
    std::thread::spawn(evict_if_needed);
}
