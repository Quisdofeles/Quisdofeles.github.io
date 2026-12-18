// Everything the page asks of (or hears from) the Rust side, in one place.
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import type { Preset } from "./render/effects/types";
import type { MediaKind } from "./render/types";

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
  kind: MediaKind;
  path: string;
  size: number;
  stamp: string;
  thumb: string | null;
  meta: { duration?: number; width?: number; height?: number } | null;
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
}

export type FitMode = "fill" | "fit" | "stretch";

/** The setup every monitor shares (key "all" in UiConfig.monitors). */
export interface ViewConfig {
  media?: string | null;
  /** Effect preset id ("" = no effect). */
  effect?: string;
  /** Parked: transitions aren't picked in the UI right now; media switches crossfade. */
  transition?: string;
  /** Before v0.4: frame-slot widgets. Kept only so older versions still read their settings. */
  widgets?: Record<string, string>;
}

/** A module on a monitor, in grid units from the top-left of the monitor's work area. */
export interface PlacedModule {
  id: string;
  x: number;
  y: number;
  /** Size in grid units, if the user resized it (else the module's default size). */
  w?: number;
  h?: number;
}

export interface Weather {
  temp: number;
  hi: number | null;
  lo: number | null;
  code: number;
  isDay: boolean;
  city: string;
  source: "windows" | "ip";
}

export interface UiConfig {
  monitors: Record<string, ViewConfig>;
  fit: Record<string, FitMode>;
  /** Effect presets by id. */
  presets: Record<string, Preset>;
  /** Module layout per monitor key (never "span:..."). */
  modules: Record<string, PlacedModule[]>;
  flags: Record<string, boolean>;
  /** Light ring around the screen edge (tray setting, off by default). */
  ring: boolean;
  /** Look of the modules, shared by every monitor. radius: card corner radius in CSS px. */
  look: { radius?: number };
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
      modules: c?.modules ?? {},
      flags: c?.flags ?? {},
      ring: c?.ring === true,
      look: c?.look ?? {},
    };
  },
  /** Save one entry of a section (null deletes it). Every window hears substrate:config. */
  saveUi: (section: "presets" | "modules" | "flags" | "look", key: string, value: unknown) =>
    invoke("save_ui_config", { section, key, value: value ?? null }),
  saveView: (key: string, value: ViewConfig) => invoke("save_ui_config", { section: "monitors", key, value }),
  saveFit: (media: string, fit: FitMode) => invoke("save_ui_config", { section: "fit", key: media, value: fit }),
  setSpan: (span: boolean) => invoke("set_span", { span }),
  toggleFront: () => invoke("toggle_front"),
  /** This window only: in front of all apps (mixer typing) or back behind the icons. */
  setFront: (front: boolean) => invoke("set_front", { front }),
  /** Module edit mode: drags on this wallpaper go to the page instead of Explorer. */
  setEditMode: (on: boolean) => invoke("set_edit_mode", { on }),
  setWeatherWanted: (wanted: boolean) => invoke("set_weather_wanted", { wanted }),
  getWeather: () => invoke<Weather | null>("get_weather"),
  /** Move a media file to the Recycle Bin. */
  deleteMedia: (id: string) => invoke<boolean>("delete_media", { id }),
  setMetricsWanted: (wanted: boolean) => invoke("set_metrics_wanted", { wanted }),
  enableCpuTemp: () => invoke<boolean>("enable_cpu_temp"),
  listMedia: () => invoke<MediaItem[]>("list_media"),
  addMedia: () => invoke<string[]>("add_media"),
  saveThumb: (id: string, stamp: string, jpeg: Uint8Array, meta: object) =>
    invoke<string | null>("save_thumb", { id, stamp, jpeg: Array.from(jpeg), meta }),
};

export const events = {
  onPaused: (cb: (paused: boolean) => void) =>
    getCurrentWebviewWindow().listen<boolean>("substrate:paused", (e) => cb(e.payload)),
  /** Mouse wheel over the desktop, forwarded by the app (physical px in this window). */
  onWheel: (cb: (w: { x: number; y: number; delta: number }) => void) =>
    getCurrentWebviewWindow().listen<{ x: number; y: number; delta: number }>("substrate:wheel", (e) => cb(e.payload)),
  onFront: (cb: (front: boolean) => void) =>
    getCurrentWebviewWindow().listen<boolean>("substrate:front", (e) => cb(e.payload)),
  /** Middle-click on the bare desktop, forwarded by the app (physical px in this window). */
  onMiddle: (cb: (p: { x: number; y: number }) => void) =>
    getCurrentWebviewWindow().listen<{ x: number; y: number }>("substrate:middle", (e) => cb(e.payload)),
  onWeather: (cb: (w: Weather) => void) => listen<Weather>("substrate:weather", (e) => cb(e.payload)),
  onMetrics: (cb: (m: Metrics) => void) => listen<Metrics>("substrate:metrics", (e) => cb(e.payload)),
  onConfig: (cb: () => void) => listen("substrate:config", () => cb()),
};
