// The modules on one monitor: placing them, edit mode (dot grid, drag, remove) and feeding
// them metrics and weather.
//
// Dragging works on the wallpaper behind the desktop icons: in edit mode Rust hands the left
// button to this page (see src-tauri/src/input.rs → edit hook) and keeps sending moves until
// the button is released, wherever the cursor goes.
import type { Metrics, PlacedModule, Weather } from "../bridge";
import { el } from "./dom";
import { GRID, fits, gridFor, nearestFree, pixelRect, settle, type Grid } from "./layout";
import { findModule } from "./registry";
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
}

export class ModuleLayer {
  readonly el = el("div", "modules");
  private grid: Grid;
  private gridEl: HTMLElement | null = null;
  private layout: PlacedModule[] = [];
  private live = new Map<string, Live>();
  private editing = false;
  private drag: { m: PlacedModule; live: Live; sx: number; sy: number; ox: number; oy: number; x: number; y: number; ok: boolean } | null = null;

  constructor(private area: HTMLElement, size: { width: number; height: number }, private host: ModuleHost) {
    this.grid = gridFor(size.width, size.height);
    area.append(this.el);
    window.addEventListener("mousemove", (e) => this.onMove(e));
    window.addEventListener("mouseup", (e) => this.onUp(e));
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
    return { metrics: defs.some((d) => d.needs?.metrics), weather: defs.some((d) => d.needs?.weather) };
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
      let l = this.live.get(m.id);
      if (!l) l = this.mount(m);
      if (l) this.position(l, m.x, m.y);
    }
    return this.layout;
  }

  private mount(m: PlacedModule): Live | undefined {
    const def = findModule(m.id);
    if (!def) return;
    const box = el("div", `module${def.card ? " card glass" : ""}`);
    box.dataset.module = def.id;
    const inst = def.mount(box);
    const remove = el("button", "remove t", "x");
    remove.title = "remove";
    remove.addEventListener("mousedown", (e) => e.stopPropagation());
    remove.addEventListener("click", (e) => {
      e.stopPropagation();
      this.toggle(def.id);
    });
    box.append(remove);
    box.addEventListener("mousedown", (e) => this.onDown(e, def.id));
    this.el.append(box);
    const live = { def, box, inst };
    this.live.set(def.id, live);
    const met = this.host.lastMetrics();
    const wx = this.host.lastWeather();
    if (met) inst.metrics?.(met);
    if (wx) inst.weather?.(wx);
    return live;
  }

  private position(l: Live, x: number, y: number) {
    const r = pixelRect(this.grid, x, y, l.def.w, l.def.h);
    Object.assign(l.box.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.width}px`, height: `${r.height}px` });
  }

  /** Add a module (at the nearest free spot to the middle) or remove it. */
  toggle(id: string) {
    if (this.has(id)) {
      this.layout = this.layout.filter((m) => m.id !== id);
    } else {
      const def = findModule(id);
      if (!def) return;
      const spot = nearestFree(this.grid, this.layout, id, Math.round((this.grid.cols - def.w) / 2), Math.round((this.grid.rows - def.h) / 3));
      if (!spot) return; // no room anywhere
      this.layout = [...this.layout, { id, ...spot }];
    }
    this.setLayout(this.layout);
    this.host.save(this.layout);
  }

  setEditing(on: boolean) {
    this.editing = on;
    if (on && !this.gridEl) {
      this.gridEl = el("div", "grid-dots");
      // Dots on the grid lines, i.e. in the gutters between modules.
      this.gridEl.style.backgroundPosition = `${this.grid.ox - GRID.unit / 2}px ${this.grid.oy - GRID.unit / 2}px`;
      this.area.prepend(this.gridEl);
    } else if (!on) {
      this.gridEl?.remove();
      this.gridEl = null;
      this.cancelDrag();
    }
  }

  metrics(m: Metrics) {
    for (const l of this.live.values()) l.inst.metrics?.(m);
  }

  weather(w: Weather) {
    for (const l of this.live.values()) l.inst.weather?.(w);
  }

  // ---------- drag ----------
  private onDown(e: MouseEvent, id: string) {
    if (!this.editing || e.button !== 0) return;
    const m = this.layout.find((p) => p.id === id);
    const live = this.live.get(id);
    if (!m || !live) return;
    e.preventDefault();
    e.stopPropagation();
    this.drag = { m, live, sx: e.clientX, sy: e.clientY, ox: m.x, oy: m.y, x: m.x, y: m.y, ok: true };
    live.box.classList.add("dragging");
  }

  private onMove(e: MouseEvent) {
    const d = this.drag;
    if (!d) return;
    if ((e.buttons & 1) === 0 && e.type === "mousemove" && performance.now() - lastDown > 300) {
      // The release happened somewhere we never heard about: drop where we are.
      this.onUp(e);
      return;
    }
    const x = Math.round(d.ox + (e.clientX - d.sx) / GRID.unit);
    const y = Math.round(d.oy + (e.clientY - d.sy) / GRID.unit);
    const cx = Math.max(0, Math.min(this.grid.cols - d.live.def.w, x));
    const cy = Math.max(0, Math.min(this.grid.rows - d.live.def.h, y));
    if (cx === d.x && cy === d.y) return;
    d.x = cx;
    d.y = cy;
    d.ok = fits(this.grid, this.layout, d.m.id, cx, cy, d.m);
    d.live.box.classList.toggle("bad", !d.ok);
    this.position(d.live, cx, cy);
  }

  private onUp(_e: MouseEvent) {
    const d = this.drag;
    if (!d) return;
    this.drag = null;
    d.live.box.classList.remove("dragging", "bad");
    if (d.ok && (d.x !== d.ox || d.y !== d.oy)) {
      d.m.x = d.x;
      d.m.y = d.y;
      this.host.save(this.layout);
    }
    this.position(d.live, d.m.x, d.m.y);
  }

  private cancelDrag() {
    if (!this.drag) return;
    const d = this.drag;
    this.drag = null;
    d.live.box.classList.remove("dragging", "bad");
    this.position(d.live, d.m.x, d.m.y);
  }

  dispose() {
    for (const l of this.live.values()) l.inst.dispose?.();
    this.live.clear();
    this.el.remove();
    this.gridEl?.remove();
  }
}

// Forwarded presses can arrive a moment before the page's button state catches up; the
// "button no longer held" check in onMove ignores the first 300 ms after a press.
let lastDown = 0;
window.addEventListener("mousedown", () => (lastDown = performance.now()), { capture: true });
