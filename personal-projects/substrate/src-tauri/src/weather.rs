//! Weather for the weather and clock modules, fetched every 15 minutes and broadcast as
//! `substrate:weather`. Only runs while some wallpaper shows the weather module and isn't
//! paused, so it costs nothing (and sends nothing anywhere) otherwise.
//!
//! Where: Windows location services first (needs "Let desktop apps access your location").
//! If that is off or fails, an approximate location from this PC's IP address.
//! City name and the IP lookup: BigDataCloud's free, keyless client endpoint.
//! Weather: Open-Meteo (free, no key), in °F.

use crate::AppState;
use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

const EVERY: Duration = Duration::from_secs(15 * 60);
const RETRY: Duration = Duration::from_secs(2 * 60);

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Weather {
    pub temp: f64,
    pub hi: f64,
    pub lo: f64,
    /// WMO weather code (Open-Meteo `weather_code`).
    pub code: i64,
    pub is_day: bool,
    /// Lowercase city name, e.g. "shiremanstown". Empty if unknown.
    pub city: String,
    /// "windows" or "ip": how the location was found.
    pub source: &'static str,
}

static LATEST: Mutex<Option<Weather>> = Mutex::new(None);
static POKED: AtomicBool = AtomicBool::new(false);

pub fn latest() -> Option<Weather> {
    LATEST.lock().ok().and_then(|w| w.clone())
}

/// A weather module just appeared: fetch soon if there is nothing yet.
pub fn poke() {
    POKED.store(true, Ordering::SeqCst);
}

pub fn spawn(app: AppHandle) {
    std::thread::Builder::new()
        .name("substrate-weather".into())
        .spawn(move || {
            // WinRT (location services) needs COM on this thread.
            let _ = unsafe {
                windows::Win32::System::Com::CoInitializeEx(None, windows::Win32::System::Com::COINIT_MULTITHREADED)
            };
            let mut next = Instant::now();
            loop {
                std::thread::sleep(Duration::from_secs(1));
                let state = app.state::<AppState>();
                let wanted = state.weather_wanted.lock().map(|m| m.values().any(|&w| w)).unwrap_or(false);
                if !wanted || state.all_paused.load(Ordering::SeqCst) {
                    continue;
                }
                // A module just appeared: hand it the last reading right away.
                if POKED.swap(false, Ordering::SeqCst) {
                    if let Some(w) = latest() {
                        let _ = app.emit("substrate:weather", w);
                    }
                }
                if Instant::now() < next {
                    continue;
                }
                match fetch() {
                    Ok(w) => {
                        eprintln!("[substrate] weather: {:?}", w);
                        if let Ok(mut l) = LATEST.lock() {
                            *l = Some(w.clone());
                        }
                        let _ = app.emit("substrate:weather", w);
                        next = Instant::now() + EVERY;
                    }
                    Err(e) => {
                        eprintln!("[substrate] weather failed: {e}");
                        next = Instant::now() + RETRY;
                    }
                }
            }
        })
        .expect("failed to start weather thread");
}

fn agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(12)))
        .user_agent("substrate-wallpaper")
        .build()
        .into()
}

fn get_json(agent: &ureq::Agent, url: &str, query: &[(&str, String)]) -> Result<serde_json::Value, String> {
    let mut req = agent.get(url);
    for (k, v) in query {
        req = req.query(*k, v);
    }
    req.call()
        .map_err(|e| e.to_string())?
        .body_mut()
        .read_json::<serde_json::Value>()
        .map_err(|e| e.to_string())
}

/// Windows location services, if the user allows desktop apps to use them.
fn windows_location() -> Option<(f64, f64)> {
    use windows::Devices::Geolocation::{GeolocationAccessStatus, Geolocator};
    use windows::Foundation::TimeSpan;
    let access = Geolocator::RequestAccessAsync().ok()?.join().ok()?;
    if access != GeolocationAccessStatus::Allowed {
        return None;
    }
    let loc = Geolocator::new().ok()?;
    // Accept a reading up to 30 minutes old; give up after 10 seconds.
    let pos = loc
        .GetGeopositionAsyncWithAgeAndTimeout(TimeSpan { Duration: 30 * 60 * 10_000_000 }, TimeSpan { Duration: 10 * 10_000_000 })
        .ok()?
        .join()
        .ok()?;
    let p = pos.Coordinate().ok()?.Point().ok()?.Position().ok()?;
    Some((p.Latitude, p.Longitude))
}

fn city_of(v: &serde_json::Value) -> String {
    let pick = |k: &str| v[k].as_str().filter(|s| !s.is_empty()).map(str::to_string);
    pick("city").or_else(|| pick("locality")).unwrap_or_default().to_lowercase()
}

fn fetch() -> Result<Weather, String> {
    let agent = agent();
    const GEO: &str = "https://api.bigdatacloud.net/data/reverse-geocode-client";
    let (lat, lon, city, source) = match windows_location() {
        Some((lat, lon)) => {
            let place = get_json(&agent, GEO, &[("latitude", lat.to_string()), ("longitude", lon.to_string()), ("localityLanguage", "en".into())])
                .unwrap_or_default();
            (lat, lon, city_of(&place), "windows")
        }
        None => {
            // No coordinates: the endpoint locates this PC by its IP address.
            let place = get_json(&agent, GEO, &[("localityLanguage", "en".into())])?;
            let lat = place["latitude"].as_f64().ok_or("no latitude from IP lookup")?;
            let lon = place["longitude"].as_f64().ok_or("no longitude from IP lookup")?;
            (lat, lon, city_of(&place), "ip")
        }
    };
    let w = get_json(
        &agent,
        "https://api.open-meteo.com/v1/forecast",
        &[
            ("latitude", format!("{lat:.3}")),
            ("longitude", format!("{lon:.3}")),
            ("current", "temperature_2m,weather_code,is_day".into()),
            ("daily", "temperature_2m_max,temperature_2m_min".into()),
            ("temperature_unit", "fahrenheit".into()),
            ("timezone", "auto".into()),
            ("forecast_days", "1".into()),
        ],
    )?;
    let cur = &w["current"];
    Ok(Weather {
        temp: cur["temperature_2m"].as_f64().ok_or("no temperature")?,
        code: cur["weather_code"].as_i64().unwrap_or(0),
        is_day: cur["is_day"].as_i64().unwrap_or(1) == 1,
        hi: w["daily"]["temperature_2m_max"][0].as_f64().unwrap_or(f64::NAN),
        lo: w["daily"]["temperature_2m_min"][0].as_f64().unwrap_or(f64::NAN),
        city,
        source,
    })
}
