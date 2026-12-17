// Everything the page asks of (or hears from) the Rust side, in one place.
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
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

/** Saved choices for one viewport (and/or the frame of one monitor). */
export interface ViewConfig {
  media?: string | null;
  effect?: string;
  transition?: string;
  widgets?: Record<string, string>;
}

export interface UiConfig {
  monitors: Record<string, ViewConfig>;
  fit: Record<string, FitMode>;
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
    return { monitors: c?.monitors ?? {}, fit: c?.fit ?? {} };
  },
  saveView: (key: string, value: ViewConfig) => invoke("save_ui_config", { section: "monitors", key, value }),
  saveFit: (media: string, fit: FitMode) => invoke("save_ui_config", { section: "fit", key: media, value: fit }),
  setSpan: (span: boolean) => invoke("set_span", { span }),
  toggleFront: () => invoke("toggle_front"),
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
  onFront: (cb: (front: boolean) => void) => listen<boolean>("substrate:front", (e) => cb(e.payload)),
  onMetrics: (cb: (m: Metrics) => void) => listen<Metrics>("substrate:metrics", (e) => cb(e.payload)),
  onConfig: (cb: () => void) => listen("substrate:config", () => cb()),
};
