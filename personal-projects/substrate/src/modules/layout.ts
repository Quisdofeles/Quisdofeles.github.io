// The module grid: geometry, default layout, sizes, snapping and overlap rules.
//
// A monitor's work area is divided into cells of about GRID.unit px, stretched a little so
// they fill it exactly. Modules are one gutter apart and a module in a corner is one gutter
// from both screen edges: every gap on screen is the same GRID.gutter.
//
// Every module is MODULE_ROWS tall (user asked: one height, small, near-square; widths fit the
// content) and keeps its one size: no resizing, the same text size everywhere. Modules that touch edge to edge
// are drawn as one card (see merge.ts).
import type { PlacedModule } from "../bridge";
import { findModule } from "./registry";

export const GRID = { unit: 24, gutter: 16 };
/** The one module height, in grid rows. */
export const MODULE_ROWS = 7;

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Grid {
  cols: number;
  rows: number;
  /** Cell size in CSS px (about GRID.unit; differs per axis so the cells fill the area). */
  ux: number;
  uy: number;
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function gridFor(width: number, height: number): Grid {
  // n cells span the area minus one gutter at each edge, plus the gutter the last module
  // doesn't draw: modules at both edges then sit exactly one gutter in.
  const spanX = width - GRID.gutter;
  const spanY = height - GRID.gutter;
  const cols = Math.max(1, Math.round(spanX / GRID.unit));
  const rows = Math.max(1, Math.round(spanY / GRID.unit));
  return { cols, rows, ux: spanX / cols, uy: spanY / rows };
}

/** Where a box is drawn, in CSS px within the area. */
export function pixelRect(g: Grid, b: Box): Rect {
  const e = GRID.gutter;
  return {
    x: e + b.x * g.ux,
    y: e + b.y * g.uy,
    width: b.w * g.ux - GRID.gutter,
    height: b.h * g.uy - GRID.gutter,
  };
}

/** Widths (columns) a module asks for while it runs: the taskbar fits its apps (user asked).
 *  Every other module keeps its definition's one size. */
export const liveWidths = new Map<string, number>();

/** A placed module's box (modules have one size each: their definition's). */
export function boxOf(m: PlacedModule): Box | null {
  const d = findModule(m.id);
  return d ? { x: m.x, y: m.y, w: liveWidths.get(m.id) ?? d.w, h: d.h } : null;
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

/**
 * The starting layout (matches the design): wordmark top left, date+time over weather top right
 * (touching: one card), diagnostics bottom left.
 */
export function defaultLayout(g: Grid): PlacedModule[] {
  const want: PlacedModule[] = [
    { id: "wordmark", x: 0, y: 0 },
    { id: "datetime", x: g.cols - size("datetime").w, y: 0 },
    { id: "weather", x: g.cols - size("weather").w, y: size("datetime").h },
    { id: "system", x: 0, y: g.rows - size("system").h },
  ];
  return settle(g, want.map((m) => ({ ...m, fit: FIT })));
}

const size = (id: string) => findModule(id)!;

/** Which sizes a saved layout was made with: 3 = small near-square cards, one height (v0.9). */
export const FIT = 3 as const;
/** Default sizes before v0.7 (no `fit`), when every module card was sized alike. */
const SIZES_V06: Record<string, { w: number; h: number }> = {
  wordmark: { w: 12, h: 4 },
  datetime: { w: 22, h: 7 },
  weather: { w: 22, h: 7 },
  system: { w: 17, h: 11 },
};
/** Default sizes in v0.7 (`fit: 1`): each fitted its content, heights differed, resizable. */
const SIZES_V07: Record<string, { w: number; h: number }> = {
  wordmark: { w: 12, h: 4 },
  datetime: { w: 22, h: 8 },
  weather: { w: 15, h: 9 },
  system: { w: 18, h: 12 },
  now_playing: { w: 20, h: 7 },
  calendar: { w: 11, h: 13 },
  focus: { w: 14, h: 8 },
  network: { w: 14, h: 7 },
};
/** Default sizes in v0.8 (`fit: 2`): one height (8 rows), wide cards. */
const SIZES_V08: Record<string, { w: number; h: number }> = {
  wordmark: { w: 23, h: 8 },
  datetime: { w: 22, h: 8 },
  weather: { w: 16, h: 8 },
  system: { w: 34, h: 8 },
  now_playing: { w: 20, h: 8 },
  calendar: { w: 16, h: 8 },
  focus: { w: 14, h: 8 },
};

/**
 * Module sizes changed (v0.7: fitted to content; v0.8: one height, no resizing; v0.9: small
 * near-square cards). A layout saved
 * with older sizes is converted once: each module takes its new size and keeps the corner it's
 * nearest to (a module flush with the right edge stays flush), and modules that were stacked
 * edge to edge stay touching (so they still read as one card).
 */
function refit(g: Grid, layout: PlacedModule[]): PlacedModule[] {
  if (layout.every((m) => m.fit === FIT)) return layout;
  type Item = { m: PlacedModule; old: Box; now: Box; right: boolean; bottom: boolean };
  const items: Item[] = [];
  for (const m of layout) {
    const d = findModule(m.id);
    if (!d || m.fit === FIT) {
      if (d) items.push({ m, old: boxOf(m)!, now: boxOf(m)!, right: false, bottom: false });
      continue;
    }
    const was = (m.fit === 2 ? SIZES_V08 : m.fit === 1 ? SIZES_V07 : SIZES_V06)[m.id] ?? { w: d.w, h: d.h };
    // A module the user had resized keeps its old footprint for working out where it goes.
    const old = { x: m.x, y: m.y, w: m.w ?? was.w, h: m.h ?? was.h };
    const { w, h } = d;
    const right = old.x + old.w / 2 > g.cols / 2;
    const bottom = old.y + old.h / 2 > g.rows / 2;
    const now = { x: right ? old.x + old.w - w : old.x, y: bottom ? old.y + old.h - h : old.y, w, h };
    items.push({ m, old, now, right, bottom });
  }
  const spans = (a: number, al: number, b: number, bl: number) => a < b + bl && b < a + al;
  // Keep stacks touching, working outward from the anchored edge.
  const byY = [...items].sort((a, b) => (a.bottom ? -(a.old.y + a.old.h) : a.old.y) - (b.bottom ? -(b.old.y + b.old.h) : b.old.y));
  for (const it of byY) {
    if (it.m.fit === FIT) continue;
    for (const o of items) {
      if (o === it || !spans(it.old.x, it.old.w, o.old.x, o.old.w)) continue;
      if (!it.bottom && o.old.y + o.old.h === it.old.y) it.now.y = o.now.y + o.now.h;
      if (it.bottom && it.old.y + it.old.h === o.old.y) it.now.y = o.now.y - it.now.h;
    }
  }
  const byX = [...items].sort((a, b) => (a.right ? -(a.old.x + a.old.w) : a.old.x) - (b.right ? -(b.old.x + b.old.w) : b.old.x));
  for (const it of byX) {
    if (it.m.fit === FIT) continue;
    for (const o of items) {
      if (o === it || !spans(it.old.y, it.old.h, o.old.y, o.old.h)) continue;
      if (!it.right && o.old.x + o.old.w === it.old.x) it.now.x = o.now.x + o.now.w;
      if (it.right && it.old.x + it.old.w === o.old.x) it.now.x = o.now.x - it.now.w;
    }
  }
  return items.map(({ m, now }) => ({ id: m.id, x: now.x, y: now.y, fit: FIT }));
}

/** Before v0.6 date and clock were two modules: they became one, "datetime", where the clock was. */
function migrate(layout: PlacedModule[]): PlacedModule[] {
  if (layout.some((m) => m.id === "datetime")) return layout.filter((m) => m.id !== "date" && m.id !== "clock");
  const old = layout.find((m) => m.id === "clock") ?? layout.find((m) => m.id === "date");
  if (!old) return layout;
  const out = layout.filter((m) => m.id !== "date" && m.id !== "clock");
  const date = layout.find((m) => m.id === "date");
  // Take the top-left of the two, so it grows into the space both used to cover.
  const x = Math.min(old.x, date?.x ?? old.x);
  const y = Math.min(old.y, date?.y ?? old.y);
  out.push({ id: "datetime", x, y });
  return out;
}

/**
 * Make a saved layout valid for this grid (a smaller monitor, a moved taskbar): unknown
 * modules are dropped, sizes are kept in range, and anything off the grid or overlapping
 * moves to the nearest free spot.
 */
export function settle(g: Grid, layout: PlacedModule[]): PlacedModule[] {
  const out: PlacedModule[] = [];
  for (const m of refit(g, migrate(layout))) {
    const d = findModule(m.id);
    if (!d || out.some((o) => o.id === m.id) || d.w > g.cols || d.h > g.rows) continue;
    const x = Math.max(0, Math.min(g.cols - d.w, Math.round(m.x)));
    const y = Math.max(0, Math.min(g.rows - d.h, Math.round(m.y)));
    const spot = fits(g, out, { x, y, w: d.w, h: d.h }) ? { x, y } : nearestFree(g, out, d.w, d.h, x, y);
    if (spot) out.push({ id: m.id, ...spot, fit: FIT });
  }
  return out;
}
