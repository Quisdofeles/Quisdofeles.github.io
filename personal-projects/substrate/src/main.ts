// Entry point for one wallpaper window.
//
// A window covers one monitor (or every monitor in span mode). It has:
// - one viewport (the media through its effect preset), drawn on the canvas;
// - per monitor: its modules (own layout per monitor) and the control pill;
// - overlays (media switcher, effect library, mixer, module library) that float over the
//   viewport and never move the media.
//
// Shared by every monitor: the media. Per wallpaper (media): effect, entrance, exit, connect,
// fit. Per monitor: module layout.
import "@fontsource/share-tech-mono/400.css";
import "./ui/styles.css";
import { api, events, type PresentationSettings, type WallpaperSettings, type FitMode, type MediaItem, type Metrics, type NowPlaying, type Taskbar, type UiConfig, type ViewConfig, type WallInfo, type Weather } from "./bridge";
import { clonePreset, halftonePresets, migrateLayers, motionPresets, newPresetId, nextPresetName, sortPresets, starterPresets } from "./effects/presets";
import { ModuleLayer } from "./modules/host";
import { FIT, defaultLayout, gridFor, type Rect } from "./modules/layout";
import { Renderer, type TransitionPlan, type Viewport } from "./render/compositor";
import type { Layer, Preset } from "./render/effects/types";
import { createContext } from "./render/gl";
import { createSource } from "./render/sources";
import { VideoSource, type LoopBlend } from "./render/sources/video";
import { isInteractive, type InteractiveSource, type SceneSettings } from "./render/scenes/builtin";
import { DEFAULT_LOOP_BLEND } from "./ui/wallpaper_settings";
import { EffectsLibrary, ModulesLibrary, TransitionsLibrary } from "./ui/libraries";
import { TransitionEditor } from "./ui/transition_editor";
import { cloneTransition, newTransitionId, nextTransitionName, sortTransitions, starterTransitions } from "./transitions/presets";
import type { TransitionPreset } from "./render/transitions/types";
import { Mixer } from "./ui/mixer";
import { Pill, type PillKind } from "./ui/pill";
import { Pointer } from "./ui/pointer";
import { Switcher } from "./ui/switcher";
import { cmd, term } from "./ui/term";

const canvas = document.getElementById("stage") as HTMLCanvasElement;
const uiRoot = document.getElementById("ui")!;

// Mouse input behind the icons: Substrate's own pointer (see ui/pointer.ts). Created first so
// it sees every mouse event before anything else does.
const pointer = new Pointer();

// Middle-click must never start the browser's autoscroll, and the side buttons must never
// navigate back/forward (they open the media carousel); no context menu either.
const SIDE_BUTTONS = [3, 4];
for (const t of ["mousedown", "mouseup", "auxclick"] as const)
  window.addEventListener(t, (e) => (e.button === 1 || SIDE_BUTTONS.includes(e.button)) && e.preventDefault());
window.addEventListener("contextmenu", (e) => e.preventDefault());

/** Px a left press on a 3D scene must move before it turns the view (a quick click does nothing). */
const DRAG_START = 6;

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
  private taskbar: Taskbar | null = null;
  private panel: OpenPanel | null = null;
  private mixer: Mixer | null = null;
  private tEditor: TransitionEditor | null = null;
  /** Typing a folder name in the carousel (window in front). */
  private typing = false;
  /** What this window is showing, to notice changes made on another monitor. */
  private shown = { media: null as string | null, effect: "", layers: "" };
  /** Module edit mode on this window (the drag hook is also on while a 3D scene shows). */
  private editingModules = false;
  private hooked = false;
  /** A left press on bare desktop over a 3D scene: turns it once it moves past DRAG_START px. */
  private press: { x: number; y: number; dragging: boolean } | null = null;
  /** The scene settings on screen (to notice changes from ./settings or another monitor). */
  private sceneLook = "";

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
    return all[SHARED];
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
  /** A wallpaper's own settings (empty when never set). */
  private wallpaper(media: string | null | undefined): WallpaperSettings {
    return (media && this.config.wallpapers[media]) || {};
  }
  /** The effect preset a wallpaper uses ("" = none, or its preset was deleted). */
  private effectOf(media: string | null | undefined): string {
    const id = this.wallpaper(media).effect ?? "";
    return this.config.presets[id] ? id : "";
  }
  private saveWallpaper(media: string, patch: Partial<WallpaperSettings>) {
    const next = { ...this.wallpaper(media), ...patch };
    for (const k of Object.keys(next) as (keyof WallpaperSettings)[]) if (next[k] === "") delete next[k];
    this.config.wallpapers[media] = next;
    void api.saveUi("wallpapers", media, next);
  }
  /**
   * Switching from one wallpaper to another: the old one's exit and connect, the new one's
   * entrance. Inside a presentation set to one transition, that one plays both ways instead.
   */
  private planFor(from: string | null, to: string | null): TransitionPlan {
    const t = this.config.transitions;
    const pres = this.view().presentation;
    const shared = pres && this.config.presentations[pres]?.transition;
    if (shared && t[shared] && to?.startsWith(`${pres}/`) && (!from || from.startsWith(`${pres}/`)))
      return { exit: from ? t[shared] : null, entrance: t[shared], connect: "sequence", overlap: 0 };
    const a = this.wallpaper(from);
    const b = this.wallpaper(to);
    return {
      exit: (from && a.exit && t[a.exit]) || null,
      entrance: (to && b.entrance && t[b.entrance]) || null,
      connect: a.connect === "overlap" ? "overlap" : "sequence",
      overlap: a.overlap ?? 0.5,
    };
  }

  /**
   * v0.10: effects became per wallpaper. Every wallpaper keeps what it showed before: the old
   * shared effect is copied to each one, once.
   */
  private async migrateEffects() {
    if (this.config.flags.wallpaperEffects) return;
    const shared = this.view().effect;
    if (shared && this.config.presets[shared]) {
      for (const m of this.media) {
        if (m.kind === "folder" || this.config.wallpapers[m.id]?.effect !== undefined) continue;
        this.config.wallpapers[m.id] = { ...this.config.wallpapers[m.id], effect: shared };
        await api.saveUi("wallpapers", m.id, this.config.wallpapers[m.id]);
      }
    }
    this.config.flags.wallpaperEffects = true;
    await api.saveUi("flags", "wallpaperEffects", true);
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

  /** v0.11: the motion starters (breathing, flicker, shimmer, signal), added once. */
  private async seedMotionPresets() {
    if (this.config.flags.motionPresetsSeeded) return;
    for (const p of motionPresets()) {
      if (!this.config.presets[p.id]) {
        this.config.presets[p.id] = p;
        await api.saveUi("presets", p.id, p);
      }
    }
    this.config.flags.motionPresetsSeeded = true;
    await api.saveUi("flags", "motionPresetsSeeded", true);
  }

  /**
   * v0.11: led_matrix and pixelate merged into matrix. Every window converts the same way, so
   * they agree; saving the same result twice is harmless. Transitions that animated an old
   * setting follow it to its new name.
   */
  private async migrateMatrix() {
    for (const [id, preset] of Object.entries(this.config.presets)) {
      if (preset?.layers && migrateLayers(preset.layers)) await api.saveUi("presets", id, preset);
    }
    const names: Record<string, string> = { dot_size: "cell_size", spacing: "gap", block_size: "cell_size" };
    for (const [id, t] of Object.entries(this.config.transitions)) {
      let changed = false;
      for (const l of t?.layers ?? [])
        for (const a of l.animate ?? [])
          if (a.effect === "led" || a.effect === "pixelate") {
            a.effect = "matrix";
            a.key = names[a.key] ?? a.key;
            changed = true;
          }
      if (changed) await api.saveUi("transitions", id, t);
    }
  }

  /** One starter per transition, copied in once (like the effect presets). */
  private async seedTransitions() {
    if (this.config.flags.transitionsSeeded) return;
    for (const p of starterTransitions()) {
      if (!this.config.transitions[p.id]) {
        this.config.transitions[p.id] = p;
        await api.saveUi("transitions", p.id, p);
      }
    }
    this.config.flags.transitionsSeeded = true;
    await api.saveUi("flags", "transitionsSeeded", true);
  }

/** Starters added after the first seeding (matrix_ramp v0.11, dither_ramp v0.11.2, light_burn
   *  + crt_power v0.15): each once. Plus the halftone effect presets (v0.15). */
  private async seedLaterStarters() {
    if (!this.config.flags.halftoneSeeded) {
      for (const p of halftonePresets()) {
        if (this.config.presets[p.id]) continue;
        this.config.presets[p.id] = p;
        await api.saveUi("presets", p.id, p);
      }
      this.config.flags.halftoneSeeded = true;
      await api.saveUi("flags", "halftoneSeeded", true);
    }
    const later = [
      ["matrixRampSeeded", "starter_t_matrix_ramp"],
      ["ditherRampSeeded", "starter_t_dither_ramp"],
      ["lightBurnSeeded", "starter_t_light_burn"],
      ["crtPowerSeeded", "starter_t_crt_power"],
    ] as const;
    for (const [flag, id] of later) {
      if (this.config.flags[flag]) continue;
      const p = starterTransitions().find((t) => t.id === id);
      if (p && !this.config.transitions[p.id]) {
        this.config.transitions[p.id] = p;
        await api.saveUi("transitions", p.id, p);
      }
      this.config.flags[flag] = true;
      await api.saveUi("flags", flag, true);
    }
  }

  async start() {
    const dpr = window.devicePixelRatio || 1;
    [this.config, this.media] = await Promise.all([api.getConfig(), api.listMedia()]);
    await this.seedPresets();
    await this.seedTransitions();
    await this.migrateMatrix();
    await this.seedMotionPresets();
    await this.seedLaterStarters();
    await this.migrateEffects();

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

    // 3D scenes: left-drag turns the view, the wheel zooms (bare desktop only), every monitor alike.
    window.addEventListener("mousemove", (e) => this.onScenePointer(e));
    window.addEventListener("mouseup", (e) => e.button === 0 && this.endScenePress());
    await events.onCamera((s) => this.interactive()?.orbit?.follow(s));
    await events.onSceneEvent((m) => this.interactive()?.receive?.(m));

    await events.onPaused((p) => this.renderer.setPaused(p));
    await events.onFront((f) => this.setFront(f));
    await pointer.listen();
    // A side-button press behind the icons arrives as an event (Rust), in window device px.
    await events.onSummon(({ x, y }) => this.summon(x / dpr, y / dpr));
    await events.onMetrics((m) => {
      this.metrics = m;
      for (const a of this.areas) a.modules.metrics(m);
      const report = { usage: m.app, ...this.renderer.stats() };
      for (const a of this.areas) a.modules.app(report);
    });
    await events.onWeather((w) => this.onWeather(w));
    await events.onNowPlaying((n) => {
      this.nowPlaying = n;
      for (const a of this.areas) a.modules.nowPlaying(n);
    });
    await events.onTaskbar((t) => this.onTaskbar(t));
    // A change on any monitor (or this one) arrives here: follow it so monitors stay in step.
    await events.onConfig(() => void this.onConfig());
    const fresh = await api.ready();
    this.renderer.setPaused(fresh?.paused ?? false);
    this.setFront(fresh?.front ?? false);
    const w = await api.getWeather();
    if (w) this.onWeather(w);

    // Dev builds: a handle for driving the wallpaper over DevTools (tests).
    if (import.meta.env.DEV) (window as unknown as { __wall: Wall }).__wall = this;
    await this.showCurrent();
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
    this.applyLoopBlend();
    this.applyScene();
    for (const a of this.areas) {
      const saved = this.config.modules[a.key];
      if (saved && JSON.stringify(saved) !== JSON.stringify(a.modules.placed)) a.modules.setLayout(saved);
    }
    this.syncNeeds();
    this.applyRing();
    this.applyLook();
    for (const a of this.areas) a.modules.dates(this.config.dates ?? {});
    for (const a of this.areas) a.pill.render();
    if (this.panel?.kind === "effects" || this.panel?.kind === "transitions")
      (this.panel as OpenPanel & { lib?: { render(): void } }).lib?.render();
  }

  /** (Re)load the saved media into the viewport with its own effect, through its transitions. */
  private async showCurrent(plan?: TransitionPlan) {
    const v = this.view();
    plan ??= this.planFor(this.shown.media, v.media ?? null);
    this.shown.media = v.media ?? null;
    if (v.media && !this.media.some((m) => m.id === v.media)) this.media = await api.listMedia(); // maybe just added
    const found = this.media.find((m) => m.id === v.media) ?? null;
    const effect = this.effectOf(v.media);
    const layers = this.mixer ? this.viewport.layers : this.layersFor(effect);
    this.shown.effect = effect;
    this.shown.layers = JSON.stringify(layers);
    this.viewport.layers = layers;
    this.setGlassBlur(layers);
    // A presentation set to let videos finish hears when this one reaches its end.
    const onEnd = () => {
      const now = this.view();
      if (found && now.media === found.id && now.presentation && this.config.presentations[now.presentation]?.videoToEnd)
        void api.videoEnded(found.id);
    };
    const scene = this.wallpaper(found?.id).scene;
    this.sceneLook = JSON.stringify(scene ?? {});
    this.press = null;
    const source = createSource(found, onEnd, this.loopBlendOf(found?.id), scene);
    const ok = await this.viewport.show(source, layers, found ? this.fitFor(found.id) : "fill", plan);
    if (!ok && found) console.warn("[substrate] could not show", found.id);
    if (isInteractive(source) && source.orbit) source.orbit.onUserCamera = (c) => void api.sceneCamera(c);
    if (isInteractive(source)) source.send = (m) => void api.sceneEvent(m);
    this.syncHook();
    for (const a of this.areas) a.hint.style.display = found ? "none" : "grid";
  }

  /** A video wallpaper's loop blend (off unless set). */
  private loopBlendOf(media: string | null | undefined): LoopBlend {
    const b = this.wallpaper(media).loopBlend;
    return { on: !!b?.on, length: b?.length ?? DEFAULT_LOOP_BLEND };
  }

  /** Loop blend changed (here or on another monitor): the playing video follows. */
  private applyLoopBlend() {
    const src = this.viewport.current?.source;
    if (src instanceof VideoSource) src.setLoopBlend(this.loopBlendOf(this.view().media));
  }

  /** The interactive 3D scene on screen (null when the wallpaper isn't one). */
  private interactive(): InteractiveSource | null {
    const src = this.viewport.current?.source;
    return isInteractive(src) ? src : null;
  }

  /** Scene settings changed (here, or saved on another monitor): the scene follows live. */
  private applyScene(preview?: SceneSettings) {
    const src = this.interactive();
    if (!src) return;
    const next = preview ?? this.wallpaper(this.view().media).scene;
    const json = JSON.stringify(next ?? {});
    if (json === this.sceneLook) return;
    this.sceneLook = json;
    src.configure(next);
  }

  /** The low-level mouse hook (Rust) takes left drags on bare desktop from Explorer: while
   *  arranging modules, and while an interactive 3D scene is the wallpaper (turning it).
   *  Icons keep working: only bare desktop is taken (and no right-click menu there). */
  private syncHook() {
    const want = this.editingModules || !!this.interactive();
    if (want === this.hooked) return;
    this.hooked = want;
    void api.setEditMode(want);
  }

  /** Left press on bare desktop (nothing of ours under it) while a 3D scene shows. */
  private onScenePress(area: Area, e: MouseEvent) {
    if (e.button !== 0 || e.target !== area.el || this.editingModules || this.panel || this.mixer || this.tEditor) return;
    if (!this.interactive()) return;
    this.press = { x: e.clientX, y: e.clientY, dragging: false };
  }

  private onScenePointer(e: MouseEvent) {
    const p = this.press;
    const orbit = this.interactive()?.orbit;
    if (!p || !orbit) return;
    const dx = e.clientX - p.x;
    const dy = e.clientY - p.y;
    if (!p.dragging) {
      if (Math.hypot(dx, dy) < DRAG_START) return;
      p.dragging = true;
      orbit.dragStart();
    }
    orbit.dragBy(dx, dy);
    this.interactive()?.drag?.(dx, dy);
    p.x = e.clientX;
    p.y = e.clientY;
  }

  private endScenePress() {
    const src = this.interactive();
    if (this.press?.dragging && src?.orbit) {
      // A shake meant something to the scene (the cube scrambles): then no glide.
      src.orbit.dragEnd();
      if (src.shaking) src.orbit.stopGlide();
    }
    this.press = null;
  }

  private onSceneWheel(area: Area, e: WheelEvent) {
    if (e.target !== area.el || this.editingModules || this.panel || this.mixer || this.tEditor) return;
    const orbit = this.interactive()?.orbit;
    if (!orbit || !e.deltaY) return;
    orbit.zoomBy(-Math.sign(e.deltaY) * Math.max(1, Math.round(Math.abs(e.deltaY) / 120)));
  }

  /** Put the saved preset on the wallpaper (live, no reload) if it changed. */
  private applyEffect() {
    const effect = this.effectOf(this.view().media);
    const layers = this.layersFor(effect);
    const json = JSON.stringify(layers);
    if (effect === this.shown.effect && json === this.shown.layers) return;
    this.shown.effect = effect;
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

  private onTaskbar(t: Taskbar) {
    this.taskbar = t;
    for (const a of this.areas) a.modules.taskbar(t);
  }

  /** Ask Rust for metrics / weather only while some module on this window shows them. */
  private syncNeeds() {
    const needs = this.areas.map((a) => a.modules.needs());
    void api.setMetricsWanted(needs.some((n) => n.metrics));
    void api.setWeatherWanted(needs.some((n) => n.weather));
    void api.setNowPlayingWanted(needs.some((n) => n.nowPlaying));
    void api.setAppMetricsWanted(needs.some((n) => n.app));
    const taskbar = needs.some((n) => n.taskbar);
    void api.setTaskbarWanted(taskbar);
    // A taskbar module that just appeared gets the last reading at once (Rust sends changes only).
    if (taskbar) void api.getTaskbar().then((t) => t && this.onTaskbar(t));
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
      lastTaskbar: () => this.taskbar,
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
    });
    el.append(hint);

    // When the page itself gets a side button (window in front, or Windows handed it the
    // click directly), same thing as the forwarded event.
    el.addEventListener("mousedown", (e) => {
      if (SIDE_BUTTONS.includes(e.button)) this.summon(e.clientX, e.clientY);
      else this.onScenePress(area, e);
    });
    el.addEventListener("wheel", (e) => this.onSceneWheel(area, e));
    this.areas.push(area);
  }

  private lastSummon = 0;
  /** Side mouse button (CSS px, window coordinates): open or close the carousel + card on that monitor. */
  private summon(x: number, y: number) {
    // The same press can arrive both ways (DOM and forwarded): take it once.
    const now = performance.now();
    if (now - this.lastSummon < 250) return;
    this.lastSummon = now;
    if (this.mixer || this.tEditor) return;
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

  /** A wallpaper's fit (saved per media; shows at once when it's the one on screen). */
  private setFit(id: string, fit: FitMode) {
    this.config.fit[id] = fit;
    void api.saveFit(id, fit);
    if (this.view().media !== id) return;
    this.viewport.setFit(fit);
    this.syncSpan();
  }

  private setFront(front: boolean) {
    pointer.setFront(front);
    for (const a of this.areas) {
      a.chip?.remove();
      a.chip = null;
      // The mixer brings the window forward itself; the chip is for Ctrl+Alt+Space.
      if (front && !this.mixer && !this.tEditor && !this.typing) {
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
    else if (kind === "transitions") this.openTransitions(area);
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
      presentation: this.view().presentation,
      applyFolder: (folder) => void this.startPresentation(folder),
      typing: (on) => {
        this.typing = on;
        void api.setFront(on);
      },
      folderDeleted: (folder) => {
        if (this.view().presentation !== folder) return;
        delete this.view().presentation;
        this.view().media = null;
        this.saveView();
        void this.showCurrent();
      },
      apply: (item) => {
        this.view().media = item.id;
        // An item inside a folder starts that presentation from it; anything else ends one.
        if (item.folder) this.view().presentation = item.folder;
        else delete this.view().presentation;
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
        area.pill.setSuppressed(false);
        if (this.panel !== panel) return;
        this.setPanel(null);
        area.pill.hide(); // closing the carousel puts the card away too
      },
      settingsShown: (open) => {
        area.pill.setSuppressed(open);
        if (!open) area.pill.show();
      },
      settings: {
        effects: () => this.presets(),
        transitions: () => sortTransitions(this.config.transitions),
        get: (id) => this.wallpaper(id),
        set: (id, patch) => {
          this.saveWallpaper(id, patch);
          if (id === this.view().media) {
            this.applyEffect();
            this.applyLoopBlend();
            this.applyScene();
          }
        },
        previewScene: (id, scene) => id === this.view().media && this.applyScene(scene),
        sceneCommand: (id, cmd) => id === this.view().media && this.interactive()?.command?.(cmd),
        liveScene: (id, key) => (id === this.view().media ? (this.interactive()?.live(key) ?? null) : null),
        fit: (id) => this.fitFor(id),
        setFit: (id, fit) => this.setFit(id, fit),
        presentation: (folder) => this.config.presentations[folder] ?? {},
        setPresentation: (folder, patch) => {
          const next: PresentationSettings = { ...this.config.presentations[folder], ...patch };
          if (next.transition === "") delete next.transition;
          this.config.presentations[folder] = next;
          void api.saveUi("presentations", folder, next);
        },
      },
    });
    const panel: OpenPanel & { sw: Switcher } = { kind: "media", area, close: () => sw.close(), sw };
    this.setPanel(panel);
    void sw.open();
  }

  /** A folder picked in the carousel: show its first item (a random one when shuffled); the app's
   *  presentation clock moves it on from there. */
  private async startPresentation(folder: string) {
    this.media = await api.listMedia();
    const items = this.media.filter((m) => m.folder === folder);
    if (!items.length) return;
    const shuffle = this.config.presentations[folder]?.order === "shuffle";
    const first = shuffle ? items[Math.floor(Math.random() * items.length)] : items[0];
    this.view().media = first.id;
    this.view().presentation = folder;
    this.saveView();
    void this.showCurrent();
    this.syncSpan();
  }

  private openEffects(area: Area, picked: string | null = null) {
    // The library takes the bottom of the screen: the control card steps aside (as for modules).
    area.pill.setSuppressed(true);
    const lib: EffectsLibrary = new EffectsLibrary(
      area.el,
      {
        presets: () => this.presets(),
        current: () => this.effectOf(this.view().media),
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
          return copy.id;
        },
        remove: (id) => {
          // Wallpapers using it fall back to no effect (effectOf ignores missing presets).
          delete this.config.presets[id];
          void api.saveUi("presets", id, null);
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
      picked,
    );
    const panel: OpenPanel & { lib: EffectsLibrary } = { kind: "effects", area, close: () => lib.close(), lib };
    this.setPanel(panel);
  }

  /** Save a preset: every wallpaper using it changes with it. */
  private savePreset(p: Preset) {
    this.config.presets[p.id] = p;
    void api.saveUi("presets", p.id, p);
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
      this.openEffects(area, draft.id); // back to the library, showing the result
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
      time: () => this.viewport.time(),
    });
    this.viewport.setLayers(draft.layers);
    this.setGlassBlur(draft.layers);
  }

  private openTransitions(area: Area, picked: string | null = null) {
    area.pill.setSuppressed(true); // the library takes the bottom of the screen
    const all = () => this.config.transitions;
    const lib: TransitionsLibrary = new TransitionsLibrary(
      area.el,
      {
        presets: () => sortTransitions(all()),
        create: () =>
          this.openTransitionEditor(area, { id: newTransitionId(), name: nextTransitionName(all()), layers: [], created: Date.now() }, true),
        edit: (id) => {
          const p = all()[id];
          if (p) this.openTransitionEditor(area, structuredClone(p), false);
        },
        duplicate: (id) => {
          const p = all()[id];
          if (!p) return null;
          const copy = cloneTransition(p, { id: newTransitionId(), name: `${p.name}_copy`.slice(0, 32), created: Date.now() });
          this.saveTransition(copy);
          return copy.id;
        },
        remove: (id) => {
          delete all()[id];
          void api.saveUi("transitions", id, null);
        },
        preview: (id) => {
          const p = all()[id];
          if (p) this.viewport.preview(p);
        },
        onClose: () => {
          area.pill.setSuppressed(false);
          area.pill.hide();
          if (this.panel === panel) this.setPanel(null);
        },
      },
      picked,
    );
    const panel: OpenPanel & { lib: TransitionsLibrary } = { kind: "transitions", area, close: () => lib.close(), lib };
    this.setPanel(panel);
  }

  private saveTransition(p: TransitionPreset) {
    this.config.transitions[p.id] = p;
    void api.saveUi("transitions", p.id, p);
  }

  /** The transition editor: like the mixer, the window comes in front while it's open (typing). */
  private openTransitionEditor(area: Area, draft: TransitionPreset, isNew: boolean) {
    this.panel?.close();
    area.pill.setSuppressed(true);
    area.el.classList.add("mixing");
    for (const a of this.areas) a.chip?.remove();
    void api.setFront(true);
    const end = (picked: string | null) => {
      this.tEditor = null;
      void api.setFront(false);
      area.pill.setSuppressed(false);
      area.el.classList.remove("mixing");
      this.openTransitions(area, picked); // back to the library
    };
    this.tEditor = new TransitionEditor(area.el, draft, isNew, {
      preview: (p) => this.viewport.preview(p),
      onSave: (p) => {
        this.saveTransition(structuredClone(p));
        end(p.id);
      },
      onCancel: () => end(isNew ? null : draft.id),
    });
  }

  private openModules(area: Area) {
    area.modules.setEditing(true);
    area.el.classList.add("editing");
    this.editingModules = true;
    this.syncHook();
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
        this.editingModules = false;
        this.syncHook();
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
