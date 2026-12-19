//! Presentations: a folder inside the media folder, shown one item at a time on a timer.
//!
//! The page sets `ui.monitors.all.presentation` (the folder) along with `media` (the item on
//! screen). This clock is the one place that moves on: when the item's time is up it writes the
//! next item into `ui.monitors.all.media` and tells every page (substrate:config), so all
//! monitors switch together, each playing the transition. Its settings, per folder, live in
//! `ui.presentations[folder]`: { interval (seconds), order ("in_order" | "shuffle"),
//! videoToEnd (bool), transition (page-side only) }.
//!
//! Time only counts while at least one wallpaper is running: during the fullscreen auto-pause
//! (or a pause from the tray) cycling stops. A paused monitor catches up when it wakes, since
//! the current item is always in the settings.
//!
//! "videoToEnd": when a video's time is up, wait until the page reports that it reached its
//! end (presentation_video_ended), so videos are never cut off mid-play.

use crate::{media, update_settings, AppState};
use std::sync::atomic::Ordering;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

const TICK: Duration = Duration::from_millis(500);
const DEFAULT_INTERVAL: f64 = 300.0;
/// Never wait longer than this for a video to end (one that never loads, for example).
const MAX_VIDEO_WAIT: Duration = Duration::from_secs(30 * 60);

#[derive(Default)]
struct Clock {
    folder: Option<String>,
    /// The item the time is counting for: a different one (picked by hand) restarts it.
    media: Option<String>,
    elapsed: Duration,
    /// Time's up, but the video on screen is playing to its end.
    waiting_since: Option<Duration>,
    /// Shuffle: the items still to come this round.
    bag: Vec<String>,
    seed: u64,
}

static CLOCK: Mutex<Option<Clock>> = Mutex::new(None);

struct Setup {
    folder: String,
    media: Option<String>,
    interval: Duration,
    shuffle: bool,
    video_to_end: bool,
}

fn read(app: &AppHandle) -> Option<Setup> {
    let state = app.state::<AppState>();
    let s = state.settings.lock().ok()?;
    let all = s.ui.get("monitors")?.get("all")?;
    let folder = all.get("presentation")?.as_str()?.to_string();
    if folder.is_empty() {
        return None;
    }
    let media = all.get("media").and_then(|v| v.as_str()).map(str::to_string);
    let p = s.ui.get("presentations").and_then(|p| p.get(&folder));
    let interval = p.and_then(|p| p.get("interval")).and_then(|v| v.as_f64()).unwrap_or(DEFAULT_INTERVAL).max(5.0);
    Some(Setup {
        media,
        interval: Duration::from_secs_f64(interval),
        shuffle: p.and_then(|p| p.get("order")).and_then(|v| v.as_str()) == Some("shuffle"),
        video_to_end: p.and_then(|p| p.get("videoToEnd")).and_then(|v| v.as_bool()).unwrap_or(false),
        folder,
    })
}

pub fn start(app: AppHandle) {
    std::thread::spawn(move || {
        let mut last = Instant::now();
        loop {
            std::thread::sleep(TICK);
            let now = Instant::now();
            let dt = now - last;
            last = now;
            tick(&app, dt);
        }
    });
}

fn tick(app: &AppHandle, dt: Duration) {
    let setup = read(app);
    let mut guard = CLOCK.lock().unwrap();
    let clock = guard.get_or_insert_with(|| Clock { seed: seed(), ..Default::default() });
    let Some(setup) = setup else {
        *clock = Clock { seed: clock.seed, ..Default::default() };
        return;
    };
    if clock.folder.as_deref() != Some(&setup.folder) || clock.media != setup.media {
        // A new presentation, or an item picked by hand: its time starts now.
        if clock.folder.as_deref() != Some(&setup.folder) {
            clock.bag.clear();
        }
        clock.folder = Some(setup.folder.clone());
        clock.media = setup.media.clone();
        clock.elapsed = Duration::ZERO;
        clock.waiting_since = None;
    }
    if app.state::<AppState>().all_paused.load(Ordering::SeqCst) {
        return; // fullscreen auto-pause (or paused from the tray): the clock stops too
    }
    clock.elapsed += dt;
    if clock.elapsed < setup.interval {
        return;
    }
    let items = media::folder_items(&setup.folder);
    let current_is_video = items.iter().any(|(id, kind)| Some(id) == setup.media.as_ref() && *kind == "video");
    if setup.video_to_end && current_is_video {
        let since = *clock.waiting_since.get_or_insert(clock.elapsed);
        if clock.elapsed - since < MAX_VIDEO_WAIT {
            return; // presentation_video_ended moves on
        }
    }
    advance(app, clock, &setup, &items);
}

/// The page saw the current video reach its end.
#[tauri::command]
pub fn presentation_video_ended(app: AppHandle, media: String) {
    let Some(setup) = read(&app) else { return };
    let mut guard = CLOCK.lock().unwrap();
    let Some(clock) = guard.as_mut() else { return };
    if clock.waiting_since.is_none() || clock.media.as_deref() != Some(media.as_str()) {
        return;
    }
    let items = media::folder_items(&setup.folder);
    advance(&app, clock, &setup, &items);
}

fn advance(app: &AppHandle, clock: &mut Clock, setup: &Setup, items: &[(String, &'static str)]) {
    let ids: Vec<&String> = items.iter().map(|(id, _)| id).collect();
    clock.elapsed = Duration::ZERO;
    clock.waiting_since = None;
    if ids.len() < 2 {
        return; // nothing to move on to
    }
    let current = setup.media.as_ref();
    let next = if setup.shuffle {
        // Every item once per round, in random order, never the same one twice in a row.
        clock.bag.retain(|id| ids.contains(&id) && Some(id) != current);
        if clock.bag.is_empty() {
            clock.bag = ids.iter().filter(|id| Some(**id) != current).map(|id| id.to_string()).collect();
        }
        let i = (next_rand(&mut clock.seed) % clock.bag.len() as u64) as usize;
        clock.bag.swap_remove(i)
    } else {
        let at = current.and_then(|c| ids.iter().position(|id| *id == c));
        ids[at.map_or(0, |i| (i + 1) % ids.len())].clone()
    };
    clock.media = Some(next.clone());
    update_settings(app, |s| {
        if let Some(all) = s.ui.get_mut("monitors").and_then(|m| m.get_mut("all")).and_then(|a| a.as_object_mut()) {
            all.insert("media".into(), serde_json::Value::String(next));
        }
    });
    let _ = app.emit("substrate:config", ());
}

fn seed() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(0x9e3779b97f4a7c15)
        | 1
}

/// xorshift64: plenty for shuffling a slideshow.
fn next_rand(s: &mut u64) -> u64 {
    *s ^= *s << 13;
    *s ^= *s >> 7;
    *s ^= *s << 17;
    *s
}
