//! Weather for the weather module, fetched every 15 minutes and broadcast as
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
    /// Feels-like temperature (°F), relative humidity (%), wind (mph), today's rain chance (%).
    pub feels: f64,
    pub humidity: f64,
    pub wind: f64,
    pub rain: f64,
    /// Local "HH:MM" (24 h), empty if unknown.
    pub sunrise: String,
    pub sunset: String,
    /// The next hours, starting with the current one.
    pub hours: Vec<Hour>,
    /// The next days, starting tomorrow.
    pub days: Vec<Day>,
}

#[derive(Serialize, Clone, Debug)]
pub struct Hour {
    /// Local hour 0–23.
    pub hour: u32,
    pub temp: f64,
    pub code: i64,
}

#[derive(Serialize, Clone, Debug)]
pub struct Day {
    /// Local date "YYYY-MM-DD".
    pub date: String,
    pub hi: f64,
    pub lo: f64,
    pub code: i64,
}

/// "2026-12-17T07:21" → "07:21".
fn clock_of(v: &serde_json::Value) -> String {
    v.as_str().and_then(|s| s.split('T').nth(1)).map(|t| t.chars().take(5).collect()).unwrap_or_default()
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
            ("current", "temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code,is_day".into()),
            ("hourly", "temperature_2m,weather_code".into()),
            ("daily", "temperature_2m_max,temperature_2m_min,weather_code,sunrise,sunset,precipitation_probability_max".into()),
            ("temperature_unit", "fahrenheit".into()),
            ("wind_speed_unit", "mph".into()),
            ("timezone", "auto".into()),
            ("forecast_days", "4".into()),
        ],
    )?;
    let cur = &w["current"];
    let f = |v: &serde_json::Value| v.as_f64().unwrap_or(f64::NAN);
    // Hourly times are local "YYYY-MM-DDTHH:00"; start at the hour we're in now.
    let now_hour: String = cur["time"].as_str().unwrap_or("").chars().take(13).collect();
    let h = &w["hourly"];
    let times = h["time"].as_array().cloned().unwrap_or_default();
    let start = times.iter().position(|t| t.as_str().map(|s| s.starts_with(&now_hour)).unwrap_or(false)).unwrap_or(0);
    let hours = (start..(start + 8).min(times.len()))
        .map(|i| Hour {
            hour: times[i].as_str().and_then(|s| s.get(11..13)).and_then(|s| s.parse().ok()).unwrap_or(0),
            temp: f(&h["temperature_2m"][i]),
            code: h["weather_code"][i].as_i64().unwrap_or(0),
        })
        .collect();
    let d = &w["daily"];
    let days = (1..4)
        .filter_map(|i| {
            Some(Day {
                date: d["time"][i].as_str()?.to_string(),
                hi: f(&d["temperature_2m_max"][i]),
                lo: f(&d["temperature_2m_min"][i]),
                code: d["weather_code"][i].as_i64().unwrap_or(0),
            })
        })
        .collect();
    Ok(Weather {
        feels: f(&cur["apparent_temperature"]),
        humidity: f(&cur["relative_humidity_2m"]),
        wind: f(&cur["wind_speed_10m"]),
        rain: f(&d["precipitation_probability_max"][0]),
        sunrise: clock_of(&d["sunrise"][0]),
        sunset: clock_of(&d["sunset"][0]),
        hours,
        days,
        temp: cur["temperature_2m"].as_f64().ok_or("no temperature")?,
        code: cur["weather_code"].as_i64().unwrap_or(0),
        is_day: cur["is_day"].as_i64().unwrap_or(1) == 1,
        hi: w["daily"]["temperature_2m_max"][0].as_f64().unwrap_or(f64::NAN),
        lo: w["daily"]["temperature_2m_min"][0].as_f64().unwrap_or(f64::NAN),
        city,
        source,
    })
}
