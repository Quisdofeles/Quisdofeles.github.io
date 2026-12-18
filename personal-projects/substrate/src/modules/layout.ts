// The module grid: geometry, default layout, sizes, snapping and overlap rules.
//
// A monitor's work area is divided into GRID.unit-px cells, centred (leftover pixels split
// evenly at the edges). A module occupies whole cells and is drawn GRID.gutter/2 inside them,
// so neighbouring modules are always exactly one gutter apart.
//
// Each module has a default size; the user can resize it (any aspect) between half and twice
// that size, and its contents scale with it (see host.ts → scaleOf).
import type { PlacedModule } from "../bridge";
import { findModule } from "./registry";

export const GRID = { unit: 24, gutter: 16 };
/** Resize limits, as a share of the module's default size. */
export const SIZE_LIMITS = { min: 0.5, max: 2 };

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

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function gridFor(width: number, height: number): Grid {
  const cols = Math.floor(width / GRID.unit);
  const rows = Math.floor(height / GRID.unit);
  return { cols, rows, ox: Math.floor((width - cols * GRID.unit) / 2), oy: Math.floor((height - rows * GRID.unit) / 2) };
}

/** Where a box is drawn, in CSS px within the area. */
export function pixelRect(g: Grid, b: Box): Rect {
  const half = GRID.gutter / 2;
  return {
    x: g.ox + b.x * GRID.unit + half,
    y: g.oy + b.y * GRID.unit + half,
    width: b.w * GRID.unit - GRID.gutter,
    height: b.h * GRID.unit - GRID.gutter,
  };
}

/** A placed module's box (its saved size, or its default). */
export function boxOf(m: PlacedModule): Box | null {
  const d = findModule(m.id);
  return d ? { x: m.x, y: m.y, w: m.w ?? d.w, h: m.h ?? d.h } : null;
}

/** Allowed width/height range for a module. */
export function sizeRange(id: string) {
  const d = findModule(id)!;
  return {
    minW: Math.max(2, Math.ceil(d.w * SIZE_LIMITS.min)),
    maxW: Math.floor(d.w * SIZE_LIMITS.max),
    minH: Math.max(2, Math.ceil(d.h * SIZE_LIMITS.min)),
    maxH: Math.floor(d.h * SIZE_LIMITS.max),
  };
}

const overlaps = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const inside = (g: Grid, b: Box) => b.x >= 0 && b.y >= 0 && b.x + b.w <= g.cols && b.y + b.h <= g.rows;

/** Can this box sit here without leaving the grid or touching another module? */
export function fits(g: Grid, layout: PlacedModule[], box: Box, ignore?: PlacedModule): boolean {
  if (!inside(g, box)) return false;
  return layout.every((m) => {
    if (m === ignore) return true;
    const o = boxOf(m);
    return !o || !overlaps(box, o);
  });
}

/** The free spot nearest (x, y) for a w×h box, or null if it fits nowhere. */
export function nearestFree(g: Grid, layout: PlacedModule[], w: number, h: number, x: number, y: number, ignore?: PlacedModule) {
  let best: { x: number; y: number } | null = null;
  let bestD = Infinity;
  for (let yy = 0; yy + h <= g.rows; yy++)
    for (let xx = 0; xx + w <= g.cols; xx++) {
      const dist = (xx - x) ** 2 + (yy - y) ** 2;
      if (dist < bestD && fits(g, layout, { x: xx, y: yy, w, h }, ignore)) {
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
 * modules are dropped, sizes are kept in range, and anything off the grid or overlapping
 * moves to the nearest free spot.
 */
export function settle(g: Grid, layout: PlacedModule[]): PlacedModule[] {
  const out: PlacedModule[] = [];
  for (const m of layout) {
    const d = findModule(m.id);
    if (!d || out.some((o) => o.id === m.id)) continue;
    const r = sizeRange(m.id);
    let w = Math.max(r.minW, Math.min(r.maxW, Math.round(m.w ?? d.w), g.cols));
    let h = Math.max(r.minH, Math.min(r.maxH, Math.round(m.h ?? d.h), g.rows));
    const x = Math.max(0, Math.min(g.cols - w, Math.round(m.x)));
    const y = Math.max(0, Math.min(g.rows - h, Math.round(m.y)));
    let spot = fits(g, out, { x, y, w, h }) ? { x, y } : nearestFree(g, out, w, h, x, y);
    if (!spot && (w !== d.w || h !== d.h)) {
      // No room at the custom size: fall back to the default size.
      w = d.w;
      h = d.h;
      spot = nearestFree(g, out, w, h, x, y);
    }
    if (!spot) continue;
    const placed: PlacedModule = { id: m.id, ...spot };
    if (w !== d.w || h !== d.h) Object.assign(placed, { w, h });
    out.push(placed);
  }
  return out;
}
