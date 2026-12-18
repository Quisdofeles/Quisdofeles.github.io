// The module grid: geometry, default layout, snapping and overlap rules.
//
// A monitor's work area is divided into GRID.unit-px cells, centred (leftover pixels split
// evenly at the edges). A module occupies whole cells and is drawn GRID.gutter/2 inside them,
// so neighbouring modules are always exactly one gutter apart.
import type { PlacedModule } from "../bridge";
import { findModule } from "./registry";

export const GRID = { unit: 24, gutter: 16 };

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Grid {
  cols: number;
  rows: number;
  /** Pixel offset of cell (0,0). */
  ox: number;
  oy: number;
}

export function gridFor(width: number, height: number): Grid {
  const cols = Math.floor(width / GRID.unit);
  const rows = Math.floor(height / GRID.unit);
  return { cols, rows, ox: Math.floor((width - cols * GRID.unit) / 2), oy: Math.floor((height - rows * GRID.unit) / 2) };
}

/** Where a module at (x, y) is drawn, in CSS px within the area. */
export function pixelRect(g: Grid, x: number, y: number, w: number, h: number): Rect {
  const half = GRID.gutter / 2;
  return {
    x: g.ox + x * GRID.unit + half,
    y: g.oy + y * GRID.unit + half,
    width: w * GRID.unit - GRID.gutter,
    height: h * GRID.unit - GRID.gutter,
  };
}

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
const boxOf = (m: PlacedModule): Box | null => {
  const d = findModule(m.id);
  return d ? { x: m.x, y: m.y, w: d.w, h: d.h } : null;
};
const overlaps = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const inside = (g: Grid, b: Box) => b.x >= 0 && b.y >= 0 && b.x + b.w <= g.cols && b.y + b.h <= g.rows;

/** Can `id` sit at (x, y) without leaving the grid or touching another module? */
export function fits(g: Grid, layout: PlacedModule[], id: string, x: number, y: number, ignore?: PlacedModule): boolean {
  const d = findModule(id);
  if (!d) return false;
  const box = { x, y, w: d.w, h: d.h };
  if (!inside(g, box)) return false;
  return layout.every((m) => m === ignore || !overlaps(box, boxOf(m) ?? { x: -99, y: -99, w: 0, h: 0 }));
}

/** The free spot nearest (x, y), or null if the module fits nowhere. */
export function nearestFree(g: Grid, layout: PlacedModule[], id: string, x: number, y: number, ignore?: PlacedModule) {
  const d = findModule(id);
  if (!d) return null;
  let best: { x: number; y: number } | null = null;
  let bestD = Infinity;
  for (let yy = 0; yy + d.h <= g.rows; yy++)
    for (let xx = 0; xx + d.w <= g.cols; xx++) {
      const dist = (xx - x) ** 2 + (yy - y) ** 2;
      if (dist < bestD && fits(g, layout, id, xx, yy, ignore)) {
        bestD = dist;
        best = { x: xx, y: yy };
      }
    }
  return best;
}

/** The starting layout (matches the design): wordmark top left, date/clock/weather top right, system bottom left. */
export function defaultLayout(g: Grid): PlacedModule[] {
  const right = g.cols - 1;
  const want: PlacedModule[] = [
    { id: "wordmark", x: 1, y: 1 },
    { id: "date", x: right - 20, y: 1 },
    { id: "clock", x: right - 13, y: 1 },
    { id: "weather", x: right - 20, y: 8 },
    { id: "system", x: 1, y: g.rows - 1 - 11 },
  ];
  return settle(g, want);
}

/**
 * Make a saved layout valid for this grid (a smaller monitor, a moved taskbar): unknown
 * modules are dropped, and anything off the grid or overlapping moves to the nearest free spot.
 */
export function settle(g: Grid, layout: PlacedModule[]): PlacedModule[] {
  const out: PlacedModule[] = [];
  for (const m of layout) {
    const d = findModule(m.id);
    if (!d || out.some((o) => o.id === m.id)) continue;
    const x = Math.max(0, Math.min(g.cols - d.w, Math.round(m.x)));
    const y = Math.max(0, Math.min(g.rows - d.h, Math.round(m.y)));
    const spot = fits(g, out, m.id, x, y) ? { x, y } : nearestFree(g, out, m.id, x, y);
    if (spot) out.push({ id: m.id, ...spot });
  }
  return out;
}
