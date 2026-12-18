// Modules: fixed-size, non-customisable things placed on a monitor's grid
// (wordmark, date, clock, weather, system monitor). The user only adds, removes and moves them.
//
// Adding a module = adding ONE file in ./list/ that default-exports a ModuleDef.
import type { Metrics, Weather } from "../bridge";

export interface ModuleInstance {
  metrics?(m: Metrics): void;
  weather?(w: Weather): void;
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
  needs?: { metrics?: boolean; weather?: boolean };
  mount(el: HTMLElement): ModuleInstance;
}
