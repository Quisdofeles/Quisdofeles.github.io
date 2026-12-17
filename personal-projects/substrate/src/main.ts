// Entry point for one wallpaper window.
//
// A window covers one monitor (or every monitor in span mode). It has:
// - one viewport (the media, with its effect and transition), drawn on the canvas;
// - one frame per monitor (widget slots + controls), floating over the canvas;
// - overlays (switcher, pickers) that float over the viewport and never move the media.
import "./ui/styles.css";
import { api, events, type FitMode, type MediaItem, type Metrics, type UiConfig, type ViewConfig, type WallInfo } from "./bridge";
import { Renderer, type Viewport } from "./render/compositor";
import { createContext } from "./render/gl";
import { createSource } from "./render/sources";
import { EFFECTS, findEffect, DEFAULT_EFFECT } from "./render/effects/registry";
import { TRANSITIONS, findTransition, DEFAULT_TRANSITION } from "./render/transitions/registry";
import "@fontsource-variable/martian-mono/wdth.css";
import { FRAME, SLOTS, SLOT_NAMES, type Rect, type SlotId } from "./ui/layout";
import { openPanel } from "./ui/panel";
import { Switcher } from "./ui/switcher";
import { WIDGETS, findWidget, upgradeWidgets, type WidgetInstance } from "./widgets/registry";

const canvas = document.getElementById("stage") as HTMLCanvasElement;
const uiRoot = document.getElementById("ui")!;

// Drop doubled input. Right after a click, Windows can briefly make this window active and
// hand it the next click directly, while Substrate also forwards the same click from the
// desktop, so the page sees it twice (one card step becomes two, a toggle flips back).
// An identical event at the same spot within a few milliseconds is that copy, not a real
// second click (real double-clicks are much further apart). Registered first, so the copy
// is stopped before anything else sees it.
const DUP_MS = 40;
const DUP_PX = 3;
const lastSeen = new Map<string, { t: number; x: number; y: number }>();
for (const type of ["mousedown", "mouseup", "click", "auxclick", "dblclick"] as const) {
  window.addEventListener(
    type,
    (e) => {
      const m = e as MouseEvent;
      const key = `${type}:${m.button}`;
      const now = { t: performance.now(), x: m.clientX, y: m.clientY };
      const prev = lastSeen.get(key);
      lastSeen.set(key, now);
      const copy =
        prev !== undefined &&
        now.t - prev.t < DUP_MS &&
        Math.abs(now.x - prev.x) <= DUP_PX &&
        Math.abs(now.y - prev.y) <= DUP_PX;
      if (copy) {
        e.stopImmediatePropagation();
        e.preventDefault();
      }
    },
    { capture: true },
  );
}

// Middle-click must never start the browser's autoscroll; no context menu either.
window.addEventListener("mousedown", (e) => e.button === 1 && e.preventDefault());
window.addEventListener("contextmenu", (e) => e.preventDefault());

/** Settings key of the one setup all monitors share. */
const SHARED = "all";

interface Area {
  key: string;
  rect: Rect; // CSS px, window coordinates
  el: HTMLElement;
  slots: Map<SlotId, HTMLElement>;
  widgets: Map<SlotId, WidgetInstance>;
  hint: HTMLElement;
  chip: HTMLElement | null;
}

class Wall {
  private renderer: Renderer;
  private viewport: Viewport;
  private areas: Area[] = [];
  private config: UiConfig = { monitors: {}, fit: {} };
  private media: MediaItem[] = [];
  private editing = false;
  private switcherOpen = false;
  private metrics: Metrics | null = null;
  /** What this window is currently showing, to notice changes made on another monitor. */
  private shown = { media: null as string | null, effect: "" };
  private shownWidgets = "";

  constructor(private info: WallInfo) {
    this.renderer = new Renderer(canvas, createContext(canvas));
    this.viewport = this.renderer.addViewport();
  }

  // ---------- config ----------
  // Every monitor mirrors one shared setup (media, effect, transition, widgets).
  // A media set to Stretch spans all monitors instead (see syncSpan).
  private view(): ViewConfig {
    const all = this.config.monitors;
    if (!all[SHARED]) {
      // First start with mirrored monitors: carry over an older per-monitor setup if there is
      // one. Every window makes the same pick, so they agree before anything is saved.
      const keys = Object.keys(all).sort();
      const old = keys.map((k) => all[k]).find((v) => v?.media) ?? (keys.length ? all[keys[0]] : undefined);
      all[SHARED] = old
        ? structuredClone(old)
        : { media: null, effect: DEFAULT_EFFECT, transition: DEFAULT_TRANSITION, widgets: { "top-left": "brand", "bottom-left": "system" } };
    }
    upgradeWidgets((all[SHARED].widgets ??= {})); // old one-number widgets become System data
    return all[SHARED];
  }
  private saveView() {
    void api.saveView(SHARED, this.view());
  }
  private fitFor(id: string): FitMode {
    const f = this.config.fit[id];
    return f === "fit" || f === "stretch" ? f : "fill"; // older choices (fit + blur, original) become fill
  }

  /** Stretch = one picture across every monitor; anything else = monitors mirror each other. */
  private syncSpan() {
    const id = this.view().media;
    const want = !!id && this.fitFor(id) === "stretch";
    if (want !== this.info.span) void api.setSpan(want);
  }

  async start() {
    const dpr = window.devicePixelRatio || 1;
    [this.config, this.media] = await Promise.all([api.getConfig(), api.listMedia()]);

    // The media fills the whole window (full bleed, under the taskbar too, like any wallpaper);
    // each monitor's frame floats over it inside that monitor's work area.
    const rects = this.info.monitors.map((m) => ({ x: m.x / dpr, y: m.y / dpr, width: m.width / dpr, height: m.height / dpr }));
    this.viewport.rect = { x: 0, y: 0, width: Math.round(canvas.clientWidth * dpr), height: Math.round(canvas.clientHeight * dpr) };
    this.info.monitors.forEach((m, i) => this.buildArea(m.key, rects[i]));

    // Pointer position for shaders (iMouse), in viewport device px with origin bottom-left.
    window.addEventListener("mousemove", (e) => {
      const x = e.clientX * dpr - this.viewport.rect.x;
      const y = this.viewport.rect.height - (e.clientY * dpr - this.viewport.rect.y);
      this.viewport.mouse = { x, y };
      if (this.viewport.current?.source.kind === "shader") this.renderer.requestFrame();
    });

    await events.onPaused((p) => this.renderer.setPaused(p));
    await events.onFront((f) => this.setFront(f));
    // Turn forwarded wheel notches into ordinary wheel events where the pointer is.
    await events.onWheel(({ x, y, delta }) => {
      const cx = x / devicePixelRatio;
      const cy = y / devicePixelRatio;
      const target = document.elementFromPoint(cx, cy) ?? document.body;
      target.dispatchEvent(new WheelEvent("wheel", { deltaY: -delta, deltaMode: 0, clientX: cx, clientY: cy, bubbles: true }));
    });
    await events.onMetrics((m) => this.onMetrics(m));
    // A change on any monitor (or this one) arrives here: follow it so monitors stay mirrored.
    await events.onConfig(async () => {
      this.config = await api.getConfig();
      const v = this.view();
      if ((v.media ?? null) !== this.shown.media || (v.effect ?? "") !== this.shown.effect) void this.showCurrent();
      else if (v.media) this.viewport.setFit(this.fitFor(v.media));
      if (JSON.stringify(v.widgets ?? {}) !== this.shownWidgets) for (const a of this.areas) this.mountWidgets(a);
    });
    const fresh = await api.ready();
    this.renderer.setPaused(fresh?.paused ?? false);
    this.setFront(fresh?.front ?? false);

    await this.showCurrent(TRANSITIONS.find((t) => t.id === "crossfade")!);
    this.renderer.requestFrame();
    this.syncSpan(); // e.g. the saved media is set to Stretch but windows are per monitor
  }

  /** (Re)load the saved media + effect into the viewport. */
  private async showCurrent(def = findTransition(this.view().transition)) {
    const v = this.view();
    this.shown = { media: v.media ?? null, effect: v.effect ?? "" };
    const item = this.media.find((m) => m.id === v.media) ?? null;
    if (v.media && !item) this.media = await api.listMedia(); // maybe just added
    const found = this.media.find((m) => m.id === v.media) ?? null;
    const ok = await this.viewport.show(createSource(found), findEffect(v.effect), found ? this.fitFor(found.id) : "fill", def);
    if (!ok && found) console.warn("[substrate] could not show", found.id);
    for (const a of this.areas) a.hint.style.display = found ? "none" : "block";
  }

  // ---------- frame ----------
  private buildArea(key: string, rect: Rect) {
    const el = document.createElement("section");
    el.className = "area";
    Object.assign(el.style, { left: `${rect.x}px`, top: `${rect.y}px`, width: `${rect.width}px`, height: `${rect.height}px` });

    // Two glass strips floating over the media (geometry in layout.ts, look in styles.css).
    const top = document.createElement("header");
    top.className = "frame-bar top";
    const bottom = document.createElement("footer");
    bottom.className = "frame-bar bottom";

    const slots = new Map<SlotId, HTMLElement>();
    for (const id of SLOTS) {
      const s = document.createElement("div");
      s.className = "slot";
      s.dataset.slot = id;
      s.dataset.label = `// ${SLOT_NAMES[id]}`;
      s.addEventListener("click", (e) => {
        if (!this.editing) return;
        e.stopPropagation();
        this.pickWidget(area, id);
      });
      (id.startsWith("top") ? top : bottom).append(s);
      slots.set(id, s);
    }

    const controls = document.createElement("div");
    controls.className = "controls";
    const ctl = (label: string, fn: (b: HTMLButtonElement) => void) => {
      const b = document.createElement("button");
      b.className = "ctl";
      b.textContent = label;
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        fn(b);
      });
      controls.append(b);
      return b;
    };
    ctl("media", () => this.openSwitcher(area));
    ctl("effect", () => this.pickEffect(area));
    ctl("transition", () => this.pickTransition(area));
    ctl("widgets", (b) => this.toggleEditing(b));
    bottom.append(controls);

    const hint = document.createElement("div");
    hint.className = "hint";
    hint.innerHTML = "no media loaded<br>middle-click anywhere, or press <b>media</b>";

    el.append(top, bottom, hint);
    uiRoot.append(el);

    // Middle-click anywhere on this monitor (not on UI) opens the switcher here.
    el.addEventListener("mousedown", (e) => {
      if (e.button === 1 && !this.switcherOpen) this.openSwitcher(area);
    });

    const area: Area = { key, rect, el, slots, widgets: new Map(), hint, chip: null };
    this.areas.push(area);
    this.mountWidgets(area);
  }

  private mountWidgets(area: Area) {
    for (const w of area.widgets.values()) w.dispose?.();
    area.widgets.clear();
    const placed = this.view().widgets ?? {};
    this.shownWidgets = JSON.stringify(placed);
    for (const id of SLOTS) {
      const slot = area.slots.get(id)!;
      slot.innerHTML = "";
      slot.className = "slot";
      const def = findWidget(placed[id]);
      if (!def) continue;
      const inner = document.createElement("div");
      inner.className = "widget";
      slot.append(inner);
      const inst = def.mount(inner);
      if (this.metrics) inst.update?.(this.metrics);
      area.widgets.set(id, inst);
    }
    // Ask Rust for metrics only while some metric widget is on screen.
    const wanted = Object.values(placed).some((w) => findWidget(w)?.metrics);
    void api.setMetricsWanted(wanted);
  }

  private onMetrics(m: Metrics) {
    this.metrics = m;
    for (const a of this.areas) for (const w of a.widgets.values()) w.update?.(m);
  }

  private setFront(front: boolean) {

    for (const a of this.areas) {
      a.chip?.remove();
      a.chip = null;
      if (front) {
        const chip = document.createElement("div");
        chip.className = "front-chip";
        chip.textContent = "in front · ctrl+alt+space or click here to send back";
        chip.addEventListener("click", (e) => {
          e.stopPropagation();
          void api.toggleFront();
        });
        a.el.append(chip);
        a.chip = chip;
      }
    }
  }

  // ---------- pickers ----------
  private openSwitcher(area: Area) {
    if (this.switcherOpen) return;
    this.switcherOpen = true;
    const sw = new Switcher(area.el, {
      area: { x: 0, y: 0, width: area.rect.width, height: area.rect.height },
      currentId: this.view().media,
      fitFor: (id) => this.fitFor(id),
      apply: (item) => {
        this.view().media = item.id;
        this.saveView();
        if (!this.media.some((m) => m.id === item.id)) this.media.push(item);
        void this.showCurrent();
        this.syncSpan();
      },
      setFit: (item, fit) => {
        this.config.fit[item.id] = fit;
        void api.saveFit(item.id, fit);
        if (this.view().media === item.id) {
          this.viewport.setFit(fit);
          this.syncSpan();
        }
      },
      onClose: () => (this.switcherOpen = false),
    });
    void sw.open();
  }

  private pickEffect(area: Area) {
    openPanel(
      area.el,
      { title: "Effect", current: this.view().effect, options: EFFECTS.map((e) => ({ id: e.id, label: e.name })) },
      (id) => {
        if (id === this.view().effect) return;
        this.view().effect = id;
        this.saveView();
        void this.showCurrent();
      },
    );
  }

  private pickTransition(area: Area) {
    openPanel(
      area.el,
      {
        title: "Transition",
        current: this.view().transition,
        options: TRANSITIONS.map((t) => ({ id: t.id, label: t.name, hint: t.duration ? `${(t.duration / 1000).toFixed(1)}s` : "instant" })),
      },
      (id) => {
        this.view().transition = id;
        this.saveView();
      },
    );
  }

  private toggleEditing(button: HTMLButtonElement) {
    this.editing = !this.editing;
    for (const a of this.areas) a.el.classList.toggle("editing", this.editing);
    for (const b of document.querySelectorAll<HTMLButtonElement>(".ctl")) {
      if (b.textContent === "widgets" || b.textContent === "done") b.textContent = this.editing ? "done" : "widgets";
    }
    button.classList.toggle("on", this.editing);
  }

  private pickWidget(area: Area, slot: SlotId) {
    const placed = (this.view().widgets ??= {});
    const isTop = slot.startsWith("top");
    const x = slot.endsWith("left") ? FRAME.inset : slot.endsWith("right") ? undefined : area.rect.width / 2 - 130;
    openPanel(
      area.el,
      {
        title: SLOT_NAMES[slot],
        current: placed[slot] ?? "",
        options: [{ id: "", label: "Empty" }, ...WIDGETS.map((w) => ({ id: w.id, label: w.name }))],
        anchor: {
          ...(isTop ? { top: FRAME.inset + FRAME.bar + 8 } : { bottom: FRAME.inset + FRAME.bar + 8 }),
          ...(x === undefined ? { right: FRAME.inset } : { left: x }),
        },
      },
      (id) => {
        if (id) placed[slot] = id;
        else delete placed[slot];
        this.saveView();
        for (const a of this.areas) this.mountWidgets(a);
      },
    );
  }
}

async function boot() {
  // The Rust side registers the window's layout before creating it, but be patient anyway.
  let info: WallInfo | null = null;
  for (let i = 0; i < 20 && !info; i++) {
    info = await api.ready();
    if (!info) await new Promise((r) => setTimeout(r, 100));
  }
  if (!info) throw new Error("no wallpaper info");
  await new Wall(info).start();
}

boot().catch((err) => console.error("Substrate failed to start", err));

// Diagnostics: send errors to the Rust log (visible in dev runs).
window.addEventListener("error", (e) => void api.log(`error: ${e.message}`));
window.addEventListener("unhandledrejection", (e) => void api.log(`rejection: ${String(e.reason)}`));
const origWarn = console.warn.bind(console);
const origError = console.error.bind(console);
console.warn = (...a: unknown[]) => { origWarn(...a); void api.log(`warn: ${a.map(String).join(" ")}`); };
console.error = (...a: unknown[]) => { origError(...a); void api.log(`error: ${a.map(String).join(" ")}`); };
void api.log(`started; hevc=${document.createElement("video").canPlayType('video/mp4; codecs="hvc1.1.6.L93.B0"') || "no"}; dpr=${window.devicePixelRatio}`);
