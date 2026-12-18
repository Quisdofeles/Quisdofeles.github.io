// The modules on one monitor: placing them, edit mode (dimmed backdrop, move, resize, remove) and
// feeding them metrics and weather.
//
// Dragging works on the wallpaper behind the desktop icons: in edit mode Rust hands the left
// button to this page (see src-tauri/src/input.rs → edit hook) and keeps sending moves until
// the button is released, wherever the cursor goes. Windows doesn't count that button as held
// (the hook swallowed it), so a drag ends ONLY on mouseup, never on `buttons === 0`.
import type { Metrics, NowPlaying, PlacedModule, Weather } from "../bridge";
import { el } from "./dom";
import { boxOf, fits, gridFor, nearestFree, pixelRect, scaledSize, settle, type Box, type Grid } from "./layout";
import { findModule } from "./registry";
import { setTerm } from "../ui/term";
import type { ModuleDef, ModuleInstance } from "./types";

interface Live {
  def: ModuleDef;
  box: HTMLElement;
  inst: ModuleInstance;
}

export interface ModuleHost {
  /** The user changed this monitor's layout. */
  save(layout: PlacedModule[]): void;
  lastMetrics(): Metrics | null;
  lastWeather(): Weather | null;
  lastNowPlaying(): NowPlaying | null;
  /** The user's own calendar dates from settings. */
  dates(): Record<string, string>;
}

/** Base text size of a module at its default size; everything inside is sized in em. */
const BASE_FONT = 13;

interface Gesture {
  kind: "move" | "resize";
  m: PlacedModule;
  live: Live;
  sx: number;
  sy: number;
  start: Box;
  now: Box;
  ok: boolean;
}

export class ModuleLayer {
  readonly el = el("div", "modules");
  private grid: Grid;
  private dimEl: HTMLElement | null = null;
  private layout: PlacedModule[] = [];
  private live = new Map<string, Live>();
  private editing = false;
  private gesture: Gesture | null = null;

  constructor(private area: HTMLElement, size: { width: number; height: number }, private host: ModuleHost) {
    this.grid = gridFor(size.width, size.height);
    area.append(this.el);
    window.addEventListener("mousemove", (e) => this.onMove(e));
    window.addEventListener("mouseup", () => this.onUp());
  }

  get placed() {
    return this.layout;
  }

  has(id: string) {
    return this.layout.some((m) => m.id === id);
  }

  /** What the modules on screen need from Rust. */
  needs() {
    const defs = this.layout.map((m) => findModule(m.id)).filter((d): d is ModuleDef => !!d);
    return {
      metrics: defs.some((d) => d.needs?.metrics),
      weather: defs.some((d) => d.needs?.weather),
      nowPlaying: defs.some((d) => d.needs?.nowPlaying),
    };
  }

  /** Show a layout (saved, default or changed elsewhere). Returns the layout as placed. */
  setLayout(layout: PlacedModule[]): PlacedModule[] {
    this.layout = settle(this.grid, layout);
    const ids = new Set(this.layout.map((m) => m.id));
    for (const [id, l] of this.live) {
      if (!ids.has(id)) {
        l.inst.dispose?.();
        l.box.remove();
        this.live.delete(id);
      }
    }
    for (const m of this.layout) {
      const l = this.live.get(m.id) ?? this.mount(m);
      const b = boxOf(m);
      if (l && b) this.place(l, b);
    }
    return this.layout;
  }

  private mount(m: PlacedModule): Live | undefined {
    const def = findModule(m.id);
    if (!def) return;
    // "mod-card", not "card": the media carousel owns .card (opaque thumbnails).
    const box = el("div", `module${def.card ? " mod-card glass" : ""}`);
    box.dataset.module = def.id;
    const inst = def.mount(box);
    const remove = el("button", "remove t");
    setTerm(remove, "[x]");
    remove.title = "remove";
    remove.addEventListener("mousedown", (e) => e.stopPropagation());
    remove.addEventListener("click", (e) => {
      e.stopPropagation();
      this.toggle(def.id);
    });
    // A corner, bottom right (two equal arms, drawn in CSS): drag it to resize.
    const handle = el("div", "resize");
    handle.append(el("span", "corner"));
    handle.title = "drag to resize";
    handle.addEventListener("mousedown", (e) => this.onDown(e, def.id, "resize"));
    box.append(remove, handle);
    box.addEventListener("mousedown", (e) => this.onDown(e, def.id, "move"));
    this.el.append(box);
    const live = { def, box, inst };
    this.live.set(def.id, live);
    const met = this.host.lastMetrics();
    const wx = this.host.lastWeather();
    if (met) inst.metrics?.(met);
    if (wx) inst.weather?.(wx);
    const np = this.host.lastNowPlaying();
    if (np) inst.nowPlaying?.(np);
    inst.dates?.(this.host.dates());
    return live;
  }

  /** Position and size a module; its contents scale with the smaller of its two stretches. */
  private place(l: Live, b: Box) {
    const r = pixelRect(this.grid, b);
    const scale = Math.min(b.w / l.def.w, b.h / l.def.h);
    Object.assign(l.box.style, {
      left: `${r.x}px`,
      top: `${r.y}px`,
      width: `${r.width}px`,
      height: `${r.height}px`,
      fontSize: `${(BASE_FONT * scale).toFixed(2)}px`,
    });
  }

  /** Add a module (at the nearest free spot to the middle) or remove it. */
  toggle(id: string) {
    if (this.has(id)) {
      this.layout = this.layout.filter((m) => m.id !== id);
    } else {
      const def = findModule(id);
      if (!def) return;
      const spot = nearestFree(this.grid, this.layout, def.w, def.h, Math.round((this.grid.cols - def.w) / 2), Math.round((this.grid.rows - def.h) / 3));
      if (!spot) return; // no room anywhere
      this.layout = [...this.layout, { id, ...spot, fit: 1 }];
    }
    this.setLayout(this.layout);
    this.host.save(this.layout);
  }

  setEditing(on: boolean) {
    this.editing = on;
    // The grid isn't drawn (still snaps): the wallpaper dims so modules stand out.
    if (on && !this.dimEl) {
      this.dimEl = el("div", "edit-dim");
      this.area.prepend(this.dimEl);
    } else if (!on) {
      this.dimEl?.remove();
      this.dimEl = null;
      this.cancel();
    }
  }

  metrics(m: Metrics) {
    for (const l of this.live.values()) l.inst.metrics?.(m);
  }

  weather(w: Weather) {
    for (const l of this.live.values()) l.inst.weather?.(w);
  }

  nowPlaying(n: NowPlaying) {
    for (const l of this.live.values()) l.inst.nowPlaying?.(n);
  }

  dates(d: Record<string, string>) {
    for (const l of this.live.values()) l.inst.dates?.(d);
  }

  // ---------- move / resize ----------
  private onDown(e: MouseEvent, id: string, kind: Gesture["kind"]) {
    if (!this.editing || e.button !== 0) return;
    const m = this.layout.find((p) => p.id === id);
    const live = this.live.get(id);
    const b = m && boxOf(m);
    if (!m || !live || !b) return;
    e.preventDefault();
    e.stopPropagation();
    if (this.gesture) this.onUp(); // a release we never heard about
    this.gesture = { kind, m, live, sx: e.clientX, sy: e.clientY, start: b, now: { ...b }, ok: true };
    live.box.classList.add(kind === "move" ? "dragging" : "resizing");
  }

  private onMove(e: MouseEvent) {
    const g = this.gesture;
    if (!g) return;
    const dx = Math.round((e.clientX - g.sx) / this.grid.ux);
    const dy = Math.round((e.clientY - g.sy) / this.grid.uy);
    const next = { ...g.start };
    if (g.kind === "move") {
      next.x = Math.max(0, Math.min(this.grid.cols - next.w, g.start.x + dx));
      next.y = Math.max(0, Math.min(this.grid.rows - next.h, g.start.y + dy));
    } else {
      // Size only: the module keeps its shape. The drag's scale is the average of how far it
      // stretched each side, then both sides follow it.
      const d = g.live.def;
      const want = ((g.start.w + dx) / d.w + (g.start.h + dy) / d.h) / 2;
      const room = Math.min((this.grid.cols - next.x) / d.w, (this.grid.rows - next.y) / d.h);
      const sz = scaledSize(g.m.id, Math.min(want, room));
      next.w = sz.w;
      next.h = sz.h;
    }
    if (next.x === g.now.x && next.y === g.now.y && next.w === g.now.w && next.h === g.now.h) return;
    g.now = next;
    g.ok = fits(this.grid, this.layout, next, g.m);
    g.live.box.classList.toggle("bad", !g.ok);
    this.place(g.live, next);
  }

  private onUp() {
    const g = this.gesture;
    if (!g) return;
    this.gesture = null;
    g.live.box.classList.remove("dragging", "resizing", "bad");
    const changed = g.now.x !== g.start.x || g.now.y !== g.start.y || g.now.w !== g.start.w || g.now.h !== g.start.h;
    if (g.ok && changed) {
      g.m.x = g.now.x;
      g.m.y = g.now.y;
      const d = g.live.def;
      if (g.now.w === d.w && g.now.h === d.h) {
        delete g.m.w;
        delete g.m.h;
      } else {
        g.m.w = g.now.w;
        g.m.h = g.now.h;
      }
      this.host.save(this.layout);
    }
    this.place(g.live, boxOf(g.m)!);
  }

  private cancel() {
    const g = this.gesture;
    if (!g) return;
    this.gesture = null;
    g.live.box.classList.remove("dragging", "resizing", "bad");
    this.place(g.live, boxOf(g.m)!);
  }

  dispose() {
    for (const l of this.live.values()) l.inst.dispose?.();
    this.live.clear();
    this.el.remove();
    this.dimEl?.remove();
  }
}
