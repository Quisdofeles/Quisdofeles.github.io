// The modules on one monitor: placing them, merging touching ones into one card (merge.ts),
// edit mode (dimmed backdrop, move, remove) and feeding them metrics and weather. Modules have
// one size each and all share one height: there's no resizing.
//
// Dragging works on the wallpaper behind the desktop icons: in edit mode Rust hands the left
// button to this page (see src-tauri/src/input.rs → edit hook) and keeps sending moves until
// the button is released, wherever the cursor goes. Windows doesn't count that button as held
// (the hook swallowed it), so a drag ends ONLY on mouseup, never on `buttons === 0`.
import type { Metrics, NowPlaying, PlacedModule, Taskbar, Weather } from "../bridge";
import { el } from "./dom";
import { FIT, GRID, boxOf, fits, gridFor, liveWidths, nearestFree, pixelRect, settle, type Box, type Grid } from "./layout";
import { MergedCards } from "./merge";
import { findModule } from "./registry";
import { setTerm } from "../ui/term";
import type { AppReport, ModuleDef, ModuleInstance } from "./types";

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
  lastTaskbar(): Taskbar | null;
  /** The user's own calendar dates from settings. */
  dates(): Record<string, string>;
}

interface Gesture {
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
  private cards = new MergedCards();

  constructor(private area: HTMLElement, size: { width: number; height: number }, private host: ModuleHost) {
    this.grid = gridFor(size.width, size.height);
    this.el.append(this.cards.el);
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
      app: defs.some((d) => d.needs?.app),
      taskbar: defs.some((d) => d.needs?.taskbar),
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
    this.merge();
    return this.layout;
  }

  /**
   * Redraw the merged cards. While dragging, the module being moved counts where it's being
   * shown (so cards join and split live), unless it can't go there.
   */
  merge() {
    const g = this.gesture;
    const items: { box: Box; node: HTMLElement }[] = [];
    for (const m of this.layout) {
      const l = this.live.get(m.id);
      const b = boxOf(m);
      if (!l || !b) continue;
      if (g && g.m === m) {
        if (g.ok) items.push({ box: g.now, node: l.box });
        else l.box.classList.remove("merged");
      } else items.push({ box: b, node: l.box });
    }
    const radius = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--mod-radius")) || 22;
    this.cards.render(this.grid, items, radius);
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
    box.append(remove);
    box.addEventListener("mousedown", (e) => this.onDown(e, def.id));
    box.addEventListener("module-width", (e) => this.fitWidth(def.id, (e as CustomEvent<number>).detail));
    this.el.append(box);
    const live = { def, box, inst };
    this.live.set(def.id, live);
    const met = this.host.lastMetrics();
    const wx = this.host.lastWeather();
    if (met) inst.metrics?.(met);
    if (wx) inst.weather?.(wx);
    const np = this.host.lastNowPlaying();
    if (np) inst.nowPlaying?.(np);
    const tb = this.host.lastTaskbar();
    if (tb) inst.taskbar?.(tb);
    inst.dates?.(this.host.dates());
    return live;
  }

  /** Position a module (its size never changes; text is the one 13px everywhere). */
  private place(l: Live, b: Box) {
    const r = pixelRect(this.grid, b);
    Object.assign(l.box.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.width}px`, height: `${r.height}px` });
  }

  /** A module asked for a width in CSS px (the taskbar, to fit its apps): snap it to whole
   *  columns, keep its middle where it was, and save if that moved it. */
  private fitWidth(id: string, px: number) {
    const def = findModule(id);
    if (!def) return;
    const w = Math.max(4, Math.min(this.grid.cols, Math.ceil((px + GRID.gutter) / this.grid.ux)));
    const old = liveWidths.get(id) ?? def.w;
    if (w === old && liveWidths.has(id)) return;
    liveWidths.set(id, w);
    if (this.gesture) return; // the drag places it with the new width when it ends
    const at = (l: PlacedModule[]) => JSON.stringify(l.map((p) => [p.id, p.x, p.y]));
    const before = at(this.layout);
    const m = this.layout.find((p) => p.id === id);
    if (m && w !== old) m.x = Math.max(0, Math.round(m.x - (w - old) / 2));
    this.setLayout(this.layout);
    if (at(this.layout) !== before) this.host.save(this.layout);
  }

  /** Add a module (at the nearest free spot to the middle) or remove it. */
  toggle(id: string) {
    if (this.has(id)) {
      this.layout = this.layout.filter((m) => m.id !== id);
    } else {
      const def = findModule(id);
      if (!def) return;
      const w = liveWidths.get(id) ?? def.w;
      const spot = nearestFree(this.grid, this.layout, w, def.h, Math.round((this.grid.cols - w) / 2), Math.round((this.grid.rows - def.h) / 3));
      if (!spot) return; // no room anywhere
      this.layout = [...this.layout, { id, ...spot, fit: FIT }];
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

  app(r: AppReport) {
    for (const l of this.live.values()) l.inst.app?.(r);
  }

  nowPlaying(n: NowPlaying) {
    for (const l of this.live.values()) l.inst.nowPlaying?.(n);
  }

  taskbar(t: Taskbar) {
    for (const l of this.live.values()) l.inst.taskbar?.(t);
  }

  dates(d: Record<string, string>) {
    for (const l of this.live.values()) l.inst.dates?.(d);
  }

  // ---------- move ----------
  private onDown(e: MouseEvent, id: string) {
    if (!this.editing || e.button !== 0) return;
    const m = this.layout.find((p) => p.id === id);
    const live = this.live.get(id);
    const b = m && boxOf(m);
    if (!m || !live || !b) return;
    e.preventDefault();
    e.stopPropagation();
    if (this.gesture) this.onUp(); // a release we never heard about
    this.gesture = { m, live, sx: e.clientX, sy: e.clientY, start: b, now: { ...b }, ok: true };
    live.box.classList.add("dragging");
  }

  private onMove(e: MouseEvent) {
    const g = this.gesture;
    if (!g) return;
    const dx = Math.round((e.clientX - g.sx) / this.grid.ux);
    const dy = Math.round((e.clientY - g.sy) / this.grid.uy);
    const next = { ...g.start };
    next.x = Math.max(0, Math.min(this.grid.cols - next.w, g.start.x + dx));
    next.y = Math.max(0, Math.min(this.grid.rows - next.h, g.start.y + dy));
    if (next.x === g.now.x && next.y === g.now.y) return;
    g.now = next;
    g.ok = fits(this.grid, this.layout, next, g.m);
    g.live.box.classList.toggle("bad", !g.ok);
    this.place(g.live, next);
    this.merge();
  }

  private onUp() {
    const g = this.gesture;
    if (!g) return;
    this.gesture = null;
    g.live.box.classList.remove("dragging", "bad");
    if (g.ok && (g.now.x !== g.start.x || g.now.y !== g.start.y)) {
      g.m.x = g.now.x;
      g.m.y = g.now.y;
      this.host.save(this.layout);
    }
    this.place(g.live, boxOf(g.m)!);
    this.merge();
  }

  private cancel() {
    const g = this.gesture;
    if (!g) return;
    this.gesture = null;
    g.live.box.classList.remove("dragging", "bad");
    this.place(g.live, boxOf(g.m)!);
    this.merge();
  }

  dispose() {
    for (const l of this.live.values()) l.inst.dispose?.();
    this.live.clear();
    this.el.remove();
    this.dimEl?.remove();
  }
}
