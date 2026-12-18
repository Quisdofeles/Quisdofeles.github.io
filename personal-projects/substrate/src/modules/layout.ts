// The module grid: geometry, default layout, sizes, snapping and overlap rules.
//
// A monitor's work area is divided into cells of about GRID.unit px, stretched a little so
// they fill it exactly. Modules are one gutter apart and a module in a corner is one gutter
// from both screen edges: every gap on screen is the same GRID.gutter.
//
// Each module has a default size; the user can scale it between half and twice that size,
// keeping its shape (aspect ratio), and its contents scale with it (see host.ts → place).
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

/** A placed module's box (its saved size, or its default). */
export function boxOf(m: PlacedModule): Box | null {
  const d = findModule(m.id);
  return d ? { x: m.x, y: m.y, w: m.w ?? d.w, h: m.h ?? d.h } : null;
}

/** A module's size at a scale of its default (clamped to SIZE_LIMITS), same shape. */
export function scaledSize(id: string, scale: number): { w: number; h: number } {
  const d = findModule(id)!;
  const s = Math.max(SIZE_LIMITS.min, Math.min(SIZE_LIMITS.max, scale));
  const r = sizeRange(id);
  return {
    w: Math.max(r.minW, Math.min(r.maxW, Math.round(d.w * s))),
    h: Math.max(r.minH, Math.min(r.maxH, Math.round(d.h * s))),
  };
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

/** The starting layout (matches the design): wordmark top left, date+time and weather top right, system bottom left. */
export function defaultLayout(g: Grid): PlacedModule[] {
  const want: PlacedModule[] = [
    { id: "wordmark", x: 0, y: 0 },
    { id: "datetime", x: g.cols - size("datetime").w, y: 0 },
    { id: "weather", x: g.cols - size("weather").w, y: size("datetime").h },
    { id: "system", x: 0, y: g.rows - size("system").h },
  ];
  return settle(g, want.map((m) => ({ ...m, fit: 1 as const })));
}

const size = (id: string) => findModule(id)!;

/** Default sizes before v0.7, when every module card was sized alike, not to its content. */
const OLD_SIZES: Record<string, { w: number; h: number }> = {
  wordmark: { w: 12, h: 4 },
  datetime: { w: 22, h: 7 },
  weather: { w: 22, h: 7 },
  system: { w: 17, h: 11 },
};

/**
 * v0.7 sized every module to its content. A layout saved before that is converted once: each
 * module keeps its scale and the corner it's nearest to (a module flush with the right edge
 * stays flush), and modules that were stacked edge to edge stay touching.
 */
function refit(g: Grid, layout: PlacedModule[]): PlacedModule[] {
  if (layout.every((m) => m.fit)) return layout;
  type Item = { m: PlacedModule; old: Box; now: Box; right: boolean; bottom: boolean };
  const items: Item[] = [];
  for (const m of layout) {
    const d = findModule(m.id);
    if (!d || m.fit) {
      if (d) items.push({ m, old: boxOf(m)!, now: boxOf(m)!, right: false, bottom: false });
      continue;
    }
    const was = OLD_SIZES[m.id] ?? { w: d.w, h: d.h };
    const old = { x: m.x, y: m.y, w: m.w ?? was.w, h: m.h ?? was.h };
    const custom = m.w !== undefined || m.h !== undefined;
    const { w, h } = custom ? scaledSize(m.id, old.w / was.w) : { w: d.w, h: d.h };
    const right = old.x + old.w / 2 > g.cols / 2;
    const bottom = old.y + old.h / 2 > g.rows / 2;
    const now = { x: right ? old.x + old.w - w : old.x, y: bottom ? old.y + old.h - h : old.y, w, h };
    items.push({ m, old, now, right, bottom });
  }
  const spans = (a: number, al: number, b: number, bl: number) => a < b + bl && b < a + al;
  // Keep stacks touching, working outward from the anchored edge.
  const byY = [...items].sort((a, b) => (a.bottom ? -(a.old.y + a.old.h) : a.old.y) - (b.bottom ? -(b.old.y + b.old.h) : b.old.y));
  for (const it of byY) {
    if (it.m.fit) continue;
    for (const o of items) {
      if (o === it || !spans(it.old.x, it.old.w, o.old.x, o.old.w)) continue;
      if (!it.bottom && o.old.y + o.old.h === it.old.y) it.now.y = o.now.y + o.now.h;
      if (it.bottom && it.old.y + it.old.h === o.old.y) it.now.y = o.now.y - it.now.h;
    }
  }
  const byX = [...items].sort((a, b) => (a.right ? -(a.old.x + a.old.w) : a.old.x) - (b.right ? -(b.old.x + b.old.w) : b.old.x));
  for (const it of byX) {
    if (it.m.fit) continue;
    for (const o of items) {
      if (o === it || !spans(it.old.y, it.old.h, o.old.y, o.old.h)) continue;
      if (!it.right && o.old.x + o.old.w === it.old.x) it.now.x = o.now.x + o.now.w;
      if (it.right && it.old.x + it.old.w === o.old.x) it.now.x = o.now.x - it.now.w;
    }
  }
  return items.map(({ m, now }) => {
    const d = findModule(m.id)!;
    const out: PlacedModule = { id: m.id, x: now.x, y: now.y, fit: 1 };
    if (now.w !== d.w || now.h !== d.h) Object.assign(out, { w: now.w, h: now.h });
    return out;
  });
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
    if (!d || out.some((o) => o.id === m.id)) continue;
    // Sizes keep the module's shape (older saves may have a stretched w/h: use its width).
    let { w, h } = m.w || m.h ? scaledSize(m.id, (m.w ?? d.w) / d.w) : { w: d.w, h: d.h };
    if (w > g.cols || h > g.rows) ({ w, h } = scaledSize(m.id, Math.min(g.cols / d.w, g.rows / d.h)));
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
    const placed: PlacedModule = { id: m.id, ...spot, fit: 1 };
    if (w !== d.w || h !== d.h) Object.assign(placed, { w, h });
    out.push(placed);
  }
  return out;
}
