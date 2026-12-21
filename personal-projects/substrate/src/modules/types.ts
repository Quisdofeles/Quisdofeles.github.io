// Modules: cards placed on a monitor's grid. The user adds, removes and moves them (one
// height, no resizing; touching cards merge) and sets one corner radius for all.
//
// Adding a module = adding ONE file in ./list/ that default-exports a ModuleDef.
import type { AppUsage, Metrics, NowPlaying, Taskbar, Weather } from "../bridge";

/** Substrate's own usage (Rust) plus this window's rendering (app_usage module). */
export interface AppReport {
  usage: AppUsage | undefined;
  /** Frames drawn in the last second by this window (0 when nothing moves: drawing is on demand). */
  fps: number;
  /** Average time the page spent per frame (CPU side), ms. */
  frameMs: number;
  /** The display's refresh rate, as measured. */
  refresh: number;
}

export interface ModuleInstance {
  metrics?(m: Metrics): void;
  weather?(w: Weather): void;
  nowPlaying?(n: NowPlaying): void;
  taskbar?(t: Taskbar): void;
  app?(r: AppReport): void;
  /** The user's own dates ("MM-DD" → name), from settings. */
  dates?(d: Record<string, string>): void;
  dispose?(): void;
}

export interface ModuleDef {
  /** Stable id, saved in layouts. */
  id: string;
  /** Shown in the module library. snake_case. */
  name: string;
  /** Library order. */
  order: number;
  /** Size in grid units (see layout.ts → GRID). */
  w: number;
  h: number;
  /** Sits on a smoky glass card (false: floats bare, like the wordmark). */
  card: boolean;
  /** Needs system metrics / weather (Rust only fetches them while some module wants them). */
  needs?: { metrics?: boolean; weather?: boolean; nowPlaying?: boolean; app?: boolean; taskbar?: boolean };
  mount(el: HTMLElement): ModuleInstance;
}
