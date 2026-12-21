// Everything the page asks of (or hears from) the Rust side, in one place.
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import type { Preset } from "./render/effects/types";
import type { TransitionPreset } from "./render/transitions/types";
import type { MediaKind } from "./render/types";
import { builtinMedia, type SceneSettings } from "./render/scenes/builtin";
import type { CameraState } from "./render/scenes/orbit";

export interface MonitorArea {
  key: string;
  /** Physical pixels relative to this window. */
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WallInfo {
  span: boolean;
  paused: boolean;
  front: boolean;
  monitors: MonitorArea[];
}

export interface MediaItem {
  id: string;
  name: string;
  /** "folder": a presentation (id "name/", size = how many items). */
  kind: MediaKind | "folder";
  path: string;
  size: number;
  stamp: string;
  thumb: string | null;
  meta: { duration?: number; width?: number; height?: number } | null;
  /** The presentation folder this item is in (null: top level). */
  folder: string | null;
  /** Comes with the app (render/scenes/builtin.ts): no file, can't be deleted. */
  builtin?: boolean;
}

export interface Metrics {
  cpuUsage?: number;
  ramUsedGb?: number;
  ramTotalGb?: number;
  ramUsage?: number;
  gpuUsage?: number;
  gpuTemp?: number;
  vramUsedGb?: number;
  vramTotalGb?: number;
  cpuTemp?: number;
  cpuTempStatus: "on" | "off" | "starting";
  /** Internal drives, e.g. C: and D:. */
  drives: { name: string; usedGb: number; totalGb: number }[];
  /** Seconds since Windows started. */
  uptimeSecs: number;
  /** Network throughput over the last second, bytes/s. */
  net?: { downBps: number; upBps: number; kind: "ethernet" | "wifi" | "net" };
  /** What Substrate itself uses (only while an app_usage module is shown). */
  app?: AppUsage;
}

/** Substrate's own share of the machine: the app plus its WebView2 processes. */
export interface AppUsage {
  /** % of all cores. */
  cpu?: number;
  ramMb?: number;
  /** The busiest GPU engine's %, from our processes. */
  gpu?: number;
  vramMb?: number;
  processes: number;
  walls: { label: string; paused: boolean }[];
}

/** What Windows' media controls report (the now_playing module). */
export interface NowPlaying {
  active: boolean;
  title: string;
  artist: string;
  app: string;
  /** For a browser: the site playing ("youtube", "twitch", ...), else "". */
  site: string;
  playing: boolean;
  /** Seconds into the track when sent. */
  position: number;
  /** Seconds; 0 = unknown. */
  duration: number;
}

/** One app on the Windows taskbar (the taskbar module mirrors it). */
export interface TaskApp {
  /** AppUserModelID or program path, as the taskbar knows it. */
  id: string;
  name: string;
  pinned: boolean;
  /** Open windows. */
  running: number;
  /** In front (or was, right before the wallpaper was clicked). */
  active: boolean;
}

/** The real taskbar, read by Rust (taskbar.rs). */
export interface Taskbar {
  ok: boolean;
  apps: TaskApp[];
  /** Network name, "offline" or "". */
  net: string;
  /** "84%", "muted" or "". */
  volume: string;
  /** The app using the microphone, or "". */
  mic: string;
}

export type FitMode = "fill" | "fit" | "stretch";

/** The setup every monitor shares (key "all" in UiConfig.monitors). */
export interface ViewConfig {
  media?: string | null;
  /** Before v0.10: the effect every wallpaper shared (now each wallpaper has its own,
   *  WallpaperSettings.effect; this one was copied to every wallpaper once). */
  effect?: string;
  /** The presentation (folder) running, if any: `media` is then its item on screen, and the
   *  app moves it on (presentation.rs). */
  presentation?: string;
  /** Parked: transitions aren't picked in the UI right now; media switches crossfade. */
  transition?: string;
  /** Before v0.4: frame-slot widgets. Kept only so older versions still read their settings. */
  widgets?: Record<string, string>;
}

/** One wallpaper's own settings (ui.wallpapers[media id]), from its ./settings in the carousel. */
export interface WallpaperSettings {
  /** Effect preset id ("" or missing = no effect). */
  effect?: string;
  /** Transition preset ids (missing = the quick crossfade). */
  entrance?: string;
  exit?: string;
  /** Leaving this wallpaper: exit then entrance (sequence), or the next one's entrance starts
   *  early, by `overlap` (0–1) of the exit. */
  connect?: "sequence" | "overlap";
  overlap?: number;
  /** Videos: crossfade the last `length` seconds into the start, so imperfect loops look smooth. */
  loopBlend?: { on: boolean; length: number };
  /** 3D scenes: camera (auto-rotate, glide, zoom limits); built-in scenes: their own settings. */
  scene?: SceneSettings;
}

export const CYCLE_PRESETS = [30, 60, 300, 900, 3600] as const;

/** A presentation's settings (ui.presentations[folder]), from its ./settings tab. */
export interface PresentationSettings {
  /** Between items: a transition preset id (as exit and entrance), or ""/missing = each
   *  wallpaper's own transitions. */
  transition?: string;
  /** Seconds per item (default 300). */
  interval?: number;
  order?: "in_order" | "shuffle";
  /** Videos play to their end before moving on. */
  videoToEnd?: boolean;
}

/** A module on a monitor, in grid units from the top-left of the monitor's work area. */
export interface PlacedModule {
  id: string;
  x: number;
  y: number;
  /** Size in grid units, only in layouts saved before v0.8 (modules can't be resized now). */
  w?: number;
  h?: number;
  /** Which module sizes the layout was saved with (1: v0.7, 2: v0.8 one height); older saves
   *  are converted (layout.ts → refit). */
  fit?: 1 | 2 | 3;
}

export interface Weather {
  temp: number;
  hi: number | null;
  lo: number | null;
  code: number;
  isDay: boolean;
  city: string;
  source: "windows" | "ip";
  feels: number | null;
  humidity: number | null;
  wind: number | null;
  /** Today's rain chance, %. */
  rain: number | null;
  /** Local "HH:MM", 24 h. */
  sunrise: string;
  sunset: string;
  /** The next hours, starting with the current one (local hour 0–23). */
  hours: { hour: number; temp: number | null; code: number }[];
  /** The next days, starting tomorrow ("YYYY-MM-DD"). */
  days: { date: string; hi: number | null; lo: number | null; code: number }[];
}

export interface UiConfig {
  monitors: Record<string, ViewConfig>;
  fit: Record<string, FitMode>;
  /** Effect presets by id. */
  presets: Record<string, Preset>;
  /** Transition presets by id. */
  transitions: Record<string, TransitionPreset>;
  /** Each wallpaper's own settings, by media id (fit stays in `fit`). */
  wallpapers: Record<string, WallpaperSettings>;
  /** Each presentation's settings, by folder name. */
  presentations: Record<string, PresentationSettings>;
  /** Module layout per monitor key (never "span:..."). */
  modules: Record<string, PlacedModule[]>;
  flags: Record<string, boolean>;
  /** Light ring around the screen edge (tray setting, off by default). */
  ring: boolean;
  /** Look of the modules, shared by every monitor. radius: card corner radius in CSS px. */
  look: { radius?: number };
  /** The user's own dates for the calendar, "MM-DD" → name (e.g. "01-27": "birthday"). Kept
   *  only in the settings file, never in the code (the repo is public). */
  dates?: Record<string, string>;
}

export const fileUrl = (path: string) => convertFileSrc(path);
/** A file in the media folder, served with CORS headers so WebGL can use it. */
export const mediaUrl = (item: { id: string; stamp: string }) =>
  `${convertFileSrc(item.id, "media")}?v=${encodeURIComponent(item.stamp)}`;

export const api = {
  log: (msg: string) => invoke("log", { msg }).catch(() => {}),
  ready: () => invoke<WallInfo | null>("wallpaper_ready"),
  getConfig: async (): Promise<UiConfig> => {
    const c = await invoke<Partial<UiConfig> | null>("get_ui_config");
    return {
      monitors: c?.monitors ?? {},
      fit: c?.fit ?? {},
      presets: c?.presets ?? {},
      transitions: c?.transitions ?? {},
      wallpapers: c?.wallpapers ?? {},
      presentations: c?.presentations ?? {},
      modules: c?.modules ?? {},
      flags: c?.flags ?? {},
      ring: c?.ring === true,
      look: c?.look ?? {},
      dates: c?.dates ?? {},
    };
  },
  /** Save one entry of a section (null deletes it). Every window hears substrate:config. */
  saveUi: (section: "presets" | "transitions" | "wallpapers" | "presentations" | "modules" | "flags" | "look" | "dates", key: string, value: unknown) =>
    invoke("save_ui_config", { section, key, value: value ?? null }),
  saveView: (key: string, value: ViewConfig) => invoke("save_ui_config", { section: "monitors", key, value }),
  saveFit: (media: string, fit: FitMode) => invoke("save_ui_config", { section: "fit", key: media, value: fit }),
  setSpan: (span: boolean) => invoke("set_span", { span }),
  toggleFront: () => invoke("toggle_front"),
  /** This window only: in front of all apps (mixer typing) or back behind the icons. */
  setFront: (front: boolean) => invoke("set_front", { front }),
  /** Module edit mode: drags on this wallpaper go to the page instead of Explorer. */
  setEditMode: (on: boolean) => invoke("set_edit_mode", { on }),
  /** This window's 3D scene camera moved by the user: the other monitors follow. */
  sceneCamera: (state: CameraState) => invoke("scene_camera", { state }),
  /** A built-in scene's message to its copies on the other monitors (the cube's moves). */
  sceneEvent: (msg: unknown) => invoke("scene_event", { msg }),
  setWeatherWanted: (wanted: boolean) => invoke("set_weather_wanted", { wanted }),
  getWeather: () => invoke<Weather | null>("get_weather"),
  setNowPlayingWanted: (wanted: boolean) => invoke("set_now_playing_wanted", { wanted }),
  mediaControl: (action: "toggle" | "next" | "prev") => invoke<boolean>("media_control", { action }),
  setTaskbarWanted: (wanted: boolean) => invoke("set_taskbar_wanted", { wanted }),
  getTaskbar: () => invoke<Taskbar | null>("get_taskbar"),
  /** Launch / focus / minimize, like a click on the real taskbar button. */
  taskbarClick: (id: string, name: string) => invoke<boolean>("taskbar_click", { id, name }),
  /** Open Windows' own Start, Search, hidden-icons (^) or quick settings panel. */
  taskbarOpen: (what: "start" | "search" | "tray" | "quick" | "mic") => invoke<boolean>("taskbar_open", { what }),
  /** An app's icon: [w u32][h u32][RGBA]. */
  taskbarIcon: (id: string, name: string, size: number) => invoke<ArrayBuffer>("taskbar_icon", { id, name, size }),
  /** Move a media file to the Recycle Bin. */
  deleteMedia: (id: string) => invoke<boolean>("delete_media", { id }),
  setMetricsWanted: (wanted: boolean) => invoke("set_metrics_wanted", { wanted }),
  setAppMetricsWanted: (wanted: boolean) => invoke("set_app_metrics_wanted", { wanted }),
  enableCpuTemp: () => invoke<boolean>("enable_cpu_temp"),
  /** Every media file, each folder (kind "folder") and the files in folders. */
  /** The media folder, then the built-in scenes. */
  listMedia: async () => [...(await invoke<MediaItem[]>("list_media")), ...builtinMedia()],
  /** The presentation's current video reached its end (videoToEnd). */
  videoEnded: (media: string) => invoke("presentation_video_ended", { media }),
  /** File picker: copies into the media folder, or into a presentation folder. */
  addMedia: (folder: string | null = null) => invoke<string[]>("add_media", { folder }),
  /** A new presentation folder (null: "presentation_NN"). Returns its name. */
  createFolder: (name: string | null) => invoke<string | null>("create_folder", { name }),
  /** Put a wallpaper in a presentation (a hard link: no extra space). Returns the new id. */
  addToFolder: (id: string, folder: string) => invoke<string | null>("add_to_folder", { id, folder }),
  renameFolder: (from: string, to: string) => invoke<string | null>("rename_folder", { from, to }),
  deleteFolder: (folder: string) => invoke<boolean>("delete_folder", { folder }),
  saveThumb: (id: string, stamp: string, jpeg: Uint8Array, meta: object) =>
    invoke<string | null>("save_thumb", { id, stamp, jpeg: Array.from(jpeg), meta }),
  /** The Earth's map-tile cache (tiles.rs). */
  setTileCap: (mb: number) => invoke("set_tile_cap", { mb }).catch(() => {}),
  tileStats: () => invoke<{ cacheMb: number; cacheFiles: number; capMb: number; downloadedMb: number; downloads: number; hits: number }>("tile_stats"),
};

/** One pointer event from the app (input.rs → Pointer). */
export interface PointerEvent_ {
  kind: "move" | "down" | "up" | "leave" | "wheel";
  x: number;
  y: number;
  button: number;
  delta: number;
}

export const events = {
  onPaused: (cb: (paused: boolean) => void) =>
    getCurrentWebviewWindow().listen<boolean>("substrate:paused", (e) => cb(e.payload)),
  /** The pointer over bare desktop, from the app (physical px in this window): see ui/pointer.ts. */
  onPointer: (cb: (p: PointerEvent_) => void) =>
    getCurrentWebviewWindow().listen<PointerEvent_>("substrate:pointer", (e) => cb(e.payload)),
  /** Another monitor moved the 3D scene's camera (live while it's dragged). */
  onCamera: (cb: (s: CameraState) => void) =>
    getCurrentWebviewWindow().listen<CameraState>("substrate:camera", (e) => cb(e.payload)),
  /** A built-in scene's message from another monitor. */
  onSceneEvent: (cb: (m: unknown) => void) => getCurrentWebviewWindow().listen<unknown>("substrate:scene", (e) => cb(e.payload)),
  onFront: (cb: (front: boolean) => void) =>
    getCurrentWebviewWindow().listen<boolean>("substrate:front", (e) => cb(e.payload)),
  /** A side mouse button (back / forward) on the bare desktop, forwarded by the app (physical px in this window). */
  onSummon: (cb: (p: { x: number; y: number }) => void) =>
    getCurrentWebviewWindow().listen<{ x: number; y: number }>("substrate:summon", (e) => cb(e.payload)),
  onWeather: (cb: (w: Weather) => void) => listen<Weather>("substrate:weather", (e) => cb(e.payload)),
  onNowPlaying: (cb: (n: NowPlaying) => void) => listen<NowPlaying>("substrate:now_playing", (e) => cb(e.payload)),
  onTaskbar: (cb: (t: Taskbar) => void) => listen<Taskbar>("substrate:taskbar", (e) => cb(e.payload)),
  onMetrics: (cb: (m: Metrics) => void) => listen<Metrics>("substrate:metrics", (e) => cb(e.payload)),
  onConfig: (cb: () => void) => listen("substrate:config", () => cb()),
};
