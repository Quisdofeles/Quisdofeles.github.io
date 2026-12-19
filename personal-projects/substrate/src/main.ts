// Entry point for one wallpaper window.
//
// A window covers one monitor (or every monitor in span mode). It has:
// - one viewport (the media through its effect preset), drawn on the canvas;
// - per monitor: its modules (own layout per monitor) and the control pill;
// - overlays (media switcher, effect library, mixer, module library) that float over the
//   viewport and never move the media.
//
// Shared by every monitor: media and effect preset. Per monitor: module layout.
import "@fontsource/share-tech-mono/400.css";
import "./ui/styles.css";
import { api, events, type FitMode, type MediaItem, type Metrics, type NowPlaying, type UiConfig, type ViewConfig, type WallInfo, type Weather } from "./bridge";
import { clonePreset, newPresetId, nextPresetName, sortPresets, starterPresets } from "./effects/presets";
import { ModuleLayer } from "./modules/host";
import { FIT, defaultLayout, gridFor, type Rect } from "./modules/layout";
import { Renderer, type Viewport } from "./render/compositor";
import type { Layer, Preset } from "./render/effects/types";
import { createContext } from "./render/gl";
import { createSource } from "./render/sources";
import { TRANSITIONS, findTransition } from "./render/transitions/registry";
import { EffectsLibrary, ModulesLibrary } from "./ui/libraries";
import { Mixer } from "./ui/mixer";
import { Pill, type PillKind } from "./ui/pill";
import { Switcher } from "./ui/switcher";
import { cmd, term } from "./ui/term";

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

// Middle-click must never start the browser's autoscroll, and the side buttons must never
// navigate back/forward (they open the media carousel); no context menu either.
const SIDE_BUTTONS = [3, 4];
for (const t of ["mousedown", "mouseup", "auxclick"] as const)
  window.addEventListener(t, (e) => (e.button === 1 || SIDE_BUTTONS.includes(e.button)) && e.preventDefault());
window.addEventListener("contextmenu", (e) => e.preventDefault());

/** Settings key of the one setup all monitors share. */
const SHARED = "all";
/** Glass blur when no ASCII layer is on, and the share of the ASCII cell width otherwise. */
const BASE_BLUR = 1.5;
const BLUR_PER_CELL = 0.45;

interface Area {
  /** Monitor key (never "span:..."): module layouts follow the monitor, span mode or not. */
  key: string;
  rect: Rect; // CSS px, window coordinates
  el: HTMLElement;
  pill: Pill;
  modules: ModuleLayer;
  hint: HTMLElement;
  chip: HTMLElement | null;
}

interface OpenPanel {
  kind: PillKind | "media";
  area: Area;
  close(): void;
}

class Wall {
  private renderer: Renderer;
  private viewport: Viewport;
  private areas: Area[] = [];
  private config!: UiConfig;
  private media: MediaItem[] = [];
  private metrics: Metrics | null = null;
  private weather: Weather | null = null;
  private nowPlaying: NowPlaying | null = null;
  private panel: OpenPanel | null = null;
  private mixer: Mixer | null = null;
  /** What this window is showing, to notice changes made on another monitor. */
  private shown = { media: null as string | null, effect: "", layers: "" };

  constructor(private info: WallInfo) {
    this.renderer = new Renderer(canvas, createContext(canvas));
    this.viewport = this.renderer.addViewport();
  }

  // ---------- config ----------
  private view(): ViewConfig {
    const all = this.config.monitors;
    if (!all[SHARED]) {
      // First start with mirrored monitors: carry over an older per-monitor setup if there is
      // one. Every window makes the same pick, so they agree before anything is saved.
      const keys = Object.keys(all).sort();
      const old = keys.map((k) => all[k]).find((v) => v?.media) ?? (keys.length ? all[keys[0]] : undefined);
      all[SHARED] = old ? structuredClone(old) : { media: null, effect: "" };
    }
    const v = all[SHARED];
    if (v.effect === "clean" || (v.effect && !this.config.presets[v.effect])) v.effect = ""; // gone, or the old placeholder
    return v;
  }
  private saveView() {
    void api.saveView(SHARED, this.view());
  }
  private fitFor(id: string): FitMode {
    const f = this.config.fit[id];
    return f === "fit" || f === "stretch" ? f : "fill";
  }
  private presets(): Preset[] {
    return sortPresets(this.config.presets);
  }
  private layersFor(id: string | undefined): Layer[] {
    return (id && this.config.presets[id]?.layers) || [];
  }

  /** Stretch = one picture across every monitor; anything else = monitors mirror each other. */
  private syncSpan() {
    const id = this.view().media;
    const want = !!id && this.fitFor(id) === "stretch";
    if (want !== this.info.span) void api.setSpan(want);
  }

  /** The starter presets are copied in once; after that they're the user's to change. */
  private async seedPresets() {
    if (this.config.flags.presetsSeeded) return;
    for (const p of starterPresets()) {
      if (!this.config.presets[p.id]) {
        this.config.presets[p.id] = p;
        await api.saveUi("presets", p.id, p);
      }
    }
    this.config.flags.presetsSeeded = true;
    await api.saveUi("flags", "presetsSeeded", true);
  }

  async start() {
    const dpr = window.devicePixelRatio || 1;
    [this.config, this.media] = await Promise.all([api.getConfig(), api.listMedia()]);
    await this.seedPresets();

    // The media fills the whole window (full bleed, under the taskbar too, like any wallpaper);
    // each monitor's modules and pill float over it inside that monitor's work area.
    const rects = this.info.monitors.map((m) => ({ x: m.x / dpr, y: m.y / dpr, width: m.width / dpr, height: m.height / dpr }));
    this.viewport.rect = { x: 0, y: 0, width: Math.round(canvas.clientWidth * dpr), height: Math.round(canvas.clientHeight * dpr) };
    this.info.monitors.forEach((m, i) => this.buildArea(m.key.replace(/^span:/, ""), rects[i]));
    this.syncNeeds();
    this.applyRing();
    this.applyLook();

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
    // A side-button press behind the icons arrives as an event (Rust), in window device px.
    await events.onSummon(({ x, y }) => this.summon(x / dpr, y / dpr));
    await events.onMetrics((m) => {
      this.metrics = m;
      for (const a of this.areas) a.modules.metrics(m);
    });
    await events.onWeather((w) => this.onWeather(w));
    await events.onNowPlaying((n) => {
      this.nowPlaying = n;
      for (const a of this.areas) a.modules.nowPlaying(n);
    });
    // A change on any monitor (or this one) arrives here: follow it so monitors stay in step.
    await events.onConfig(() => void this.onConfig());
    const fresh = await api.ready();
    this.renderer.setPaused(fresh?.paused ?? false);
    this.setFront(fresh?.front ?? false);
    const w = await api.getWeather();
    if (w) this.onWeather(w);

    await this.showCurrent(TRANSITIONS.find((t) => t.id === "crossfade")!);
    this.renderer.requestFrame();
    this.syncSpan(); // e.g. the saved media is set to Stretch but windows are per monitor
  }

  private async onConfig() {
    this.config = await api.getConfig();
    const v = this.view();
    if ((v.media ?? null) !== this.shown.media) void this.showCurrent();
    else if (v.media) this.viewport.setFit(this.fitFor(v.media));
    // While the mixer is open it owns the effect on this window.
    if (!this.mixer) this.applyEffect();
    for (const a of this.areas) {
      const saved = this.config.modules[a.key];
      if (saved && JSON.stringify(saved) !== JSON.stringify(a.modules.placed)) a.modules.setLayout(saved);
    }
    this.syncNeeds();
    this.applyRing();
    this.applyLook();
    for (const a of this.areas) a.modules.dates(this.config.dates ?? {});
    for (const a of this.areas) a.pill.render();
    if (this.panel?.kind === "effects") (this.panel as OpenPanel & { lib?: EffectsLibrary }).lib?.render();
  }

  /** (Re)load the saved media into the viewport, with the shared effect preset. */
  private async showCurrent(def = findTransition(this.view().transition)) {
    const v = this.view();
    this.shown.media = v.media ?? null;
    if (v.media && !this.media.some((m) => m.id === v.media)) this.media = await api.listMedia(); // maybe just added
    const found = this.media.find((m) => m.id === v.media) ?? null;
    const layers = this.mixer ? this.viewport.layers : this.layersFor(v.effect);
    this.shown.effect = v.effect ?? "";
    this.shown.layers = JSON.stringify(layers);
    this.viewport.layers = layers;
    this.setGlassBlur(layers);
    const ok = await this.viewport.show(createSource(found), layers, found ? this.fitFor(found.id) : "fill", def);
    if (!ok && found) console.warn("[substrate] could not show", found.id);
    for (const a of this.areas) a.hint.style.display = found ? "none" : "grid";
  }

  /** Put the saved preset on the wallpaper (live, no reload) if it changed. */
  private applyEffect() {
    const v = this.view();
    const layers = this.layersFor(v.effect);
    const json = JSON.stringify(layers);
    if ((v.effect ?? "") === this.shown.effect && json === this.shown.layers) return;
    this.shown.effect = v.effect ?? "";
    this.shown.layers = json;
    this.viewport.setLayers(layers);
    this.setGlassBlur(layers);
  }

  /** Glass blur follows the ASCII cell: characters behind glass stay distinct but unreadable. */
  private setGlassBlur(layers: Layer[]) {
    const ascii = [...layers].reverse().find((l) => l.enabled && l.effect === "ascii" && l.opacity > 0.05);
    const cell = Number(ascii?.params.cell_size);
    const blur = ascii && cell > 0 ? cell * BLUR_PER_CELL : BASE_BLUR;
    document.documentElement.style.setProperty("--glass-blur", `${blur.toFixed(2)}px`);
  }

  /** Module card corner radius (modules library → // corner_radius). */
  private moduleRadius(): number {
    const r = Number(this.config.look.radius);
    return Number.isFinite(r) && r >= 0 ? r : 22;
  }
  private applyLook() {
    document.documentElement.style.setProperty("--mod-radius", `${this.moduleRadius()}px`);
    for (const a of this.areas ?? []) a.modules.merge(); // merged cards round their corners too
  }

  private applyRing() {
    for (const a of this.areas) a.el.classList.toggle("ring", this.config.ring);
  }

  private onWeather(w: Weather) {
    this.weather = w;
    for (const a of this.areas) a.modules.weather(w);
  }

  /** Ask Rust for metrics / weather only while some module on this window shows them. */
  private syncNeeds() {
    const needs = this.areas.map((a) => a.modules.needs());
    void api.setMetricsWanted(needs.some((n) => n.metrics));
    void api.setWeatherWanted(needs.some((n) => n.weather));
    void api.setNowPlayingWanted(needs.some((n) => n.nowPlaying));
  }

  // ---------- areas ----------
  private buildArea(key: string, rect: Rect) {
    const el = document.createElement("section");
    el.className = "area";
    Object.assign(el.style, { left: `${rect.x}px`, top: `${rect.y}px`, width: `${rect.width}px`, height: `${rect.height}px` });
    uiRoot.append(el);

    const modules = new ModuleLayer(el, rect, {
      save: (layout) => {
        this.config.modules[key] = structuredClone(layout);
        void api.saveUi("modules", key, layout);
        this.syncNeeds();
      },
      lastMetrics: () => this.metrics,
      lastWeather: () => this.weather,
      lastNowPlaying: () => this.nowPlaying,
      dates: () => this.config.dates ?? {},
    });
    const saved = this.config.modules[key];
    const placed = modules.setLayout(saved ?? defaultLayout(gridFor(rect.width, rect.height)));
    // An older save converted on load (see layout.ts → refit): keep the converted one.
    if (saved && saved.some((m) => m.fit !== FIT)) {
      this.config.modules[key] = structuredClone(placed);
      void api.saveUi("modules", key, placed);
    }

    const hint = document.createElement("div");
    hint.className = "hint";
    hint.append(term("// no_media_loaded", "", "div"), term("press a side mouse button to pick media", "", "div"));

    const area = { key, rect, el, modules, hint, chip: null } as unknown as Area;
    area.pill = new Pill(el, {
      pick: (kind) => this.onPill(area, kind),
      fit: () => {
        const id = this.view().media;
        return id ? this.fitFor(id) : null;
      },
      setFit: (fit) => this.setFit(fit),
    });
    el.append(hint);

    // When the page itself gets a side button (window in front, or Windows handed it the
    // click directly), same thing as the forwarded event.
    el.addEventListener("mousedown", (e) => {
      if (SIDE_BUTTONS.includes(e.button)) this.summon(e.clientX, e.clientY);
    });
    this.areas.push(area);
  }

  private lastSummon = 0;
  /** Side mouse button (CSS px, window coordinates): open or close the carousel + card on that monitor. */
  private summon(x: number, y: number) {
    // The same press can arrive both ways (DOM and forwarded): take it once.
    const now = performance.now();
    if (now - this.lastSummon < 250) return;
    this.lastSummon = now;
    if (this.mixer) return;
    const r = (a: Area) => a.rect;
    const area = this.areas.find((a) => x >= r(a).x && x < r(a).x + r(a).width && y >= r(a).y && y < r(a).y + r(a).height) ?? this.areas[0];
    if (!area) return;
    // Open: the media carousel with the control card under it. Anything open: close it all.
    const open = this.panel !== null || this.areas.some((a) => a.pill.shown);
    this.panel?.close();
    for (const a of this.areas) a.pill.hide();
    if (open) return;
    area.pill.show();
    this.openSwitcher(area);
  }

  /** Fit for the current media (saved per media). */
  private setFit(fit: FitMode) {
    const id = this.view().media;
    if (!id) return;
    this.config.fit[id] = fit;
    void api.saveFit(id, fit);
    this.viewport.setFit(fit);
    this.syncSpan();
  }

  private setFront(front: boolean) {

    for (const a of this.areas) {
      a.chip?.remove();
      a.chip = null;
      // The mixer brings the window forward itself; the chip is for Ctrl+Alt+Space.
      if (front && !this.mixer) {
        const chip = document.createElement("div");
        chip.className = "front-chip glass";
        chip.append(term("// in_front"), cmd("./send_back", () => void api.toggleFront()));
        a.el.append(chip);
        a.chip = chip;
      }
    }
  }

  // ---------- pill + panels ----------
  private onPill(area: Area, kind: PillKind) {
    const same = this.panel && this.panel.kind === kind && this.panel.area === area;
    this.panel?.close();
    if (same) return;
    area.pill.show(); // the carousel closing just hid it
    if (kind === "effects") this.openEffects(area);
    else this.openModules(area);
  }

  private setPanel(p: OpenPanel | null) {
    if (this.panel && this.panel !== p) this.panel.area.pill.setActive(null);
    this.panel = p;
    if (p) p.area.pill.setActive(p.kind);
  }

  private openSwitcher(area: Area) {
    if (this.panel) return;
    const sw = new Switcher(area.el, {
      area: { x: 0, y: 0, width: area.rect.width, height: area.rect.height },
      currentId: this.view().media,
      apply: (item) => {
        this.view().media = item.id;
        this.saveView();
        if (!this.media.some((m) => m.id === item.id)) this.media.push(item);
        void this.showCurrent();
        this.syncSpan();
        for (const a of this.areas) a.pill.render();
      },
      deleted: (id) => {
        this.media = this.media.filter((m) => m.id !== id);
        if (this.view().media === id) {
          this.view().media = null;
          this.saveView();
          void this.showCurrent();
          this.syncSpan();
        }
        for (const a of this.areas) a.pill.render();
      },
      onClose: () => {
        if (this.panel !== panel) return;
        this.setPanel(null);
        area.pill.hide(); // closing the carousel puts the card away too
      },
    });
    const panel: OpenPanel = { kind: "media", area, close: () => sw.close() };
    this.setPanel(panel);
    void sw.open();
  }

  private openEffects(area: Area) {
    // The library takes the bottom of the screen: the control card steps aside (as for modules).
    area.pill.setSuppressed(true);
    const lib: EffectsLibrary = new EffectsLibrary(
      area.el,
      {
        presets: () => this.presets(),
        current: () => this.view().effect ?? "",
        apply: (id) => {
          this.view().effect = id;
          this.saveView();
          this.applyEffect();
        },
        create: () => this.openMixer(area, { id: newPresetId(), name: nextPresetName(this.config.presets), layers: [], created: Date.now() }, true),
        edit: (id) => {
          const p = this.config.presets[id];
          if (p) this.openMixer(area, structuredClone(p), false);
        },
        duplicate: (id) => {
          const p = this.config.presets[id];
          if (!p) return;
          const copy = clonePreset(p, { id: newPresetId(), name: `${p.name}_copy`.slice(0, 32), created: Date.now() });
          this.savePreset(copy);
          lib.render();
        },
        remove: (id) => {
          delete this.config.presets[id];
          void api.saveUi("presets", id, null);
          if (this.view().effect === id) {
            this.view().effect = "";
            this.saveView();
          }
          this.applyEffect();
        },
        preview: (p) => this.viewport.snapshot(p.layers, 184, 104),
        onClose: () => {
          area.pill.setSuppressed(false);
          area.pill.hide();
          if (this.panel === panel) this.setPanel(null);
        },
      },
      `${this.view().media ?? ""}|${this.viewport.rect.width}`,
    );
    const panel: OpenPanel & { lib: EffectsLibrary } = { kind: "effects", area, close: () => lib.close(), lib };
    this.setPanel(panel);
  }

  /** Save a preset and make it the shared effect. */
  private savePreset(p: Preset) {
    this.config.presets[p.id] = p;
    void api.saveUi("presets", p.id, p);
    this.view().effect = p.id;
    this.saveView();
    this.applyEffect();
  }

  private openMixer(area: Area, draft: Preset, isNew: boolean) {
    this.panel?.close();
    area.pill.setSuppressed(true);
    area.el.classList.add("mixing");
    for (const a of this.areas) a.chip?.remove();
    void api.setFront(true);
    const end = () => {
      this.mixer = null;
      void api.setFront(false);
      area.pill.setSuppressed(false);
      area.el.classList.remove("mixing");
      this.openEffects(area); // back to the library, showing the result
    };
    this.mixer = new Mixer(area.el, draft, isNew, {
      onChange: (layers) => {
        this.viewport.setLayers(layers);
        this.setGlassBlur(layers);
      },
      onSave: (p) => {
        this.mixer = null;
        this.shown.layers = ""; // force: the saved layers replace the draft on screen
        this.savePreset(structuredClone(p));
        end();
      },
      onCancel: () => {
        this.mixer = null;
        this.shown.layers = "";
        this.applyEffect();
        end();
      },
    });
    this.viewport.setLayers(draft.layers);
    this.setGlassBlur(draft.layers);
  }

  private openModules(area: Area) {
    area.modules.setEditing(true);
    area.el.classList.add("editing");
    void api.setEditMode(true);
    // The library takes the bottom of the screen: the control card steps aside.
    area.pill.setSuppressed(true);
    const lib = new ModulesLibrary(area.el, {
      has: (id) => area.modules.has(id),
      toggle: (id) => area.modules.toggle(id),
      radius: () => this.moduleRadius(),
      setRadius: (px, save) => {
        this.config.look.radius = px;
        this.applyLook();
        if (save) void api.saveUi("look", "radius", px);
      },
      onDone: () => {
        area.pill.setSuppressed(false);
        area.pill.hide();
        area.modules.setEditing(false);
        area.el.classList.remove("editing");
        void api.setEditMode(false);
        if (this.panel === panel) this.setPanel(null);
      },
    });
    const panel: OpenPanel = { kind: "modules", area, close: () => lib.close() };
    this.setPanel(panel);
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
  // Display numbers must not flash in a fallback font.
  await Promise.race([document.fonts.load('66px "Thuast"'), new Promise((r) => setTimeout(r, 1500))]);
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
