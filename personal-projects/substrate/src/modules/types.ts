// Modules: cards placed on a monitor's grid. The user adds, removes, moves and scales them
// (same shape), and sets one corner radius for all; nothing inside is configurable.
//
// Adding a module = adding ONE file in ./list/ that default-exports a ModuleDef.
import type { Metrics, NowPlaying, Weather } from "../bridge";

export interface ModuleInstance {
  metrics?(m: Metrics): void;
  weather?(w: Weather): void;
  nowPlaying?(n: NowPlaying): void;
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
  needs?: { metrics?: boolean; weather?: boolean; nowPlaying?: boolean };
  mount(el: HTMLElement): ModuleInstance;
}
