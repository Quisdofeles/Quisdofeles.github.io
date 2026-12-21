// Settings for the carousel's centre card: a glass panel under it (./settings). Two tabs:
//
//   [wallpaper]      one wallpaper's own settings
//     // effect    |bloom|  none ascii matrix crt ...   <- ->
//     // entrance  |quick_fade|  ascii_ramp glitch_slice ...   <- ->
//     // exit      |quick_fade|  ...
//     // connect   [sequence] overlap   <- 50% ->
//     // fit       [fill] fit stretch   // loop [x] blend <- 1.00s ->   (loop: videos only)
//
//   [view]           3D scenes (v0.13): the camera you turn with left-drag and the wheel
//     // auto_rotate [x] on  <- 4°/s ->
//     // glide       [x] on
//     // zoom        min <- 40% ->  max <- 250% ->
//     // controls    left_drag: turn | wheel: zoom
//
//   [planet]         the built-in planet's own settings (any built-in scene: its settings)
//     // preset      |eclipse|  edge_on open wide slow_burn wander
//     // tilt        ━━━▌━━━ 16° [~]   angle ━━━▌━━━ -28° [~]     (two sliders a line)
//     // size        ━━━▌━━━ 1.00x [~]  flow ━━━▌━━━ 1.00x [~]
//     // glow        ━━━▌━━━ 1.00x [~]
//     // motion      tilt  [smooth] drift pulse step  <- 6s ->  ± <- 2° ->  <- 0% ->
//   Every slider has a motion toggle [~] like the mixer's; the details of the chosen one go on
//   the one motion line (so turning motion on never makes the panel taller).
//
//   [presentation]   a folder's settings (a folder card, or an item inside one)
//     // transition  |own|  ascii_ramp ...       (own = each wallpaper's own transitions)
//     // cycle       [30s] 1m 5m 15m 1h   <- 5m ->
//     // order       [in_order] shuffle
//     // videos      [x] play_to_end
//
// A folder card has only the presentation tab, a top-level file only the wallpaper tab.
// Every row is click-only. Changes save at once (and show at once when it's on screen).
// The panel never grows with the number of presets (user asked, v0.11.1): a preset row shows
// the chosen one pinned in a rimmed box, and the others on ONE line that scrolls sideways
// (wheel, or <- ->, shown only when they don't fit; faded edges). Rows never wrap.
// Editing a preset (./effects, ./transitions) changes every wallpaper using it.
import { CYCLE_PRESETS, type FitMode, type MediaItem, type PresentationSettings, type WallpaperSettings } from "../bridge";
import { cmd, setTerm, term } from "./term";
import { Slider } from "./controls";
import { MOTION_SHAPES, SPEEDS, defaultMotion, motionOn, type Motion } from "../render/effects/motion";
import { builtinScene, matchingPreset, sceneOptions, sceneValues, type BuiltinScene, type SceneParam, type SceneSettings } from "../render/scenes/builtin";
import { viewSettings, type ViewSettings } from "../render/scenes/orbit";

export interface SettingsHost {
  effects(): { id: string; name: string }[];
  transitions(): { id: string; name: string }[];
  get(media: string): WallpaperSettings;
  set(media: string, patch: Partial<WallpaperSettings>): void;
  fit(media: string): FitMode;
  setFit(media: string, fit: FitMode): void;
  presentation(folder: string): PresentationSettings;
  setPresentation(folder: string, patch: Partial<PresentationSettings>): void;
  /** A scene setting being dragged: show it on screen without saving yet. */
  previewScene?(media: string, scene: SceneSettings): void;
  /** A scene setting's value right now (moved by motion), null when it isn't moving. */
  liveScene?(media: string, key: string): number | null;
  /** A built-in scene's ./command (e.g. ./scramble), for the one on screen. */
  sceneCommand?(media: string, cmd: string): void;
}

type Tab = "wallpaper" | "view" | "scene" | "presentation";
type Choice = { id: string; name: string };

const FITS: FitMode[] = ["fill", "fit", "stretch"];
const fmtNum = (v: number, step: number) => v.toFixed(step >= 1 ? 0 : step >= 0.1 ? 1 : 2);
const OVERLAP_STEP = 0.1;
export const DEFAULT_CYCLE = 300;
export const DEFAULT_LOOP_BLEND = 1;
const LOOP_STEP = 0.25;

/** 45s, 2m30s, 5m, 1h30m */
export function cycleLabel(secs: number) {
  if (secs < 60) return `${secs}s`;
  if (secs < 3600) return secs % 60 ? `${Math.floor(secs / 60)}m${secs % 60}s` : `${secs / 60}m`;
  const m = Math.round((secs % 3600) / 60);
  return m ? `${Math.floor(secs / 3600)}h${m}m` : `${secs / 3600}h`;
}

/** The cycle steppers: finer steps for short times. */
function stepCycle(secs: number, dir: 1 | -1) {
  const size = (v: number) => (v < 60 ? 5 : v < 600 ? 30 : v < 3600 ? 300 : 1800);
  const next = dir > 0 ? secs + size(secs) : secs - size(secs - 1);
  return Math.max(5, Math.min(6 * 3600, next));
}

export class WallpaperSettingsPanel {
  readonly el = document.createElement("div");
  private tabs = document.createElement("div");
  private body = document.createElement("div");
  private item: MediaItem | null = null;
  private tab: Tab = "wallpaper";
  /** The media just added (shown with a note until another card is centred). */
  private fresh: string | null = null;
  private freshCount = 0;
  private note = document.createElement("div");
  /** [planet]: the setting whose motion the motion line shows. */
  private motionKey: string | null = null;
  /** [planet]: sliders whose thumbs follow their moving value. */
  private liveSliders: { key: string; slider: Slider }[] = [];
  private liveTimer = 0;

  private host: SettingsHost;

  /** `onChanged`: a setting was saved (the carousel caption shows them). */
  constructor(host: SettingsHost, onChanged: () => void, onClose: () => void) {
    this.host = {
      ...host,
      set: (media, patch) => (host.set(media, patch), onChanged()),
      setPresentation: (folder, patch) => (host.setPresentation(folder, patch), onChanged()),
    };
    this.el.className = "ws-panel glass";
    for (const t of ["mousedown", "click", "wheel"] as const) this.el.addEventListener(t, (e) => e.stopPropagation());
    const head = document.createElement("div");
    head.className = "ws-head";
    this.tabs.className = "ws-tabs";
    head.append(this.tabs, cmd("./close", () => onClose()));
    this.body.className = "ws-body";
    this.note.className = "ws-note";
    this.el.append(head, this.note, this.body);
  }

  /** Show the settings of this item (null: nothing to set, e.g. the add card). */
  show(item: MediaItem | null) {
    const same = item?.id === this.item?.id;
    this.item = item;
    if (item?.kind === "folder") this.tab = "presentation";
    else if (item && !item.folder && !same) this.tab = "wallpaper";
    if (!same) this.motionKey = null;
    this.render();
  }

  /** The centred item was just added: say so, and how to use it. */
  markNew(count: number) {
    this.fresh = this.item?.id ?? null;
    this.freshCount = count;
    this.render();
  }

  private render() {
    this.tabs.innerHTML = "";
    this.body.innerHTML = "";
    const item = this.item;
    const isNew = !!item && item.id === this.fresh;
    this.note.replaceChildren();
    if (isNew) {
      const more = this.freshCount > 1 ? ` (+${this.freshCount - 1} more: spin to them)` : "";
      this.note.append(term(`> new_media: set it up here, then click the card to use it${more}`, "", "div"));
    }
    this.note.hidden = !isNew;
    if (!item) return;
    const tabs: Tab[] = item.kind === "folder" ? ["presentation"] : ["wallpaper"];
    if (item.kind === "scene") tabs.push("view");
    const scene = builtinScene(item.id);
    if (scene) tabs.push("scene");
    if (item.kind !== "folder" && item.folder) tabs.push("presentation");
    if (!tabs.includes(this.tab)) this.tab = tabs[0];
    this.liveSliders = [];
    for (const t of tabs) {
      const on = t === this.tab;
      this.tabs.append(
        cmd(on ? `[${this.tabName(t)}]` : this.tabName(t), () => {
          this.tab = t;
          this.render();
        }, on ? "on" : ""),
      );
    }
    if (this.tab === "presentation") this.presentationRows(item.kind === "folder" ? item.name : item.folder!);
    else if (this.tab === "view") this.viewRows(item.id);
    else if (this.tab === "scene" && scene) this.sceneRows(item.id, scene);
    else this.wallpaperRows(item.id);
    this.tickLive();
  }

  private tabName(t: Tab) {
    return t === "scene" ? (builtinScene(this.item?.id)?.name.split("_").pop() ?? "scene") : t;
  }

  // ---------- [view]: a 3D scene's camera ----------

  private sceneOf(id: string): SceneSettings {
    return this.host.get(id).scene ?? {};
  }

  private viewRows(id: string) {
    const scene = builtinScene(id);
    const v = viewSettings(this.sceneOf(id).view, scene?.view);
    const set = (patch: Partial<ViewSettings>) => {
      const sc = this.sceneOf(id);
      this.host.set(id, { scene: { ...sc, view: { ...v, ...patch } } });
      this.render();
    };
    if (!scene?.ownSpin) this.autoRotateRow(v, set);
    const glide = this.row("// glide", [], "", () => {});
    glide.append(cmd(`${v.glide ? "[x]" : "[ ]"} on`, () => set({ glide: !v.glide }), v.glide ? "on" : ""), term("// keeps turning after you let go", "ws-dim"));
    const zoom = this.row("// zoom", [], "", () => {});
    const stops = scene?.zoomStops;
    if (stops) {
      // Named steps for how close it may go (the Earth: city .. continent).
      const i = Math.max(0, stops.findIndex((s) => Math.abs(s.value - v.zoomMin) < 1e-6));
      const inStep = (d: number) => set({ zoomMin: stops[Math.max(0, Math.min(stops.length - 1, i + d))].value });
      const outStep = (d: number) => set({ zoomMax: Math.max(100, Math.min(300, v.zoomMax + d)) });
      zoom.append(
        term("in_to", "ws-sub"),
        cmd("<-", () => inStep(-1)),
        term(stops[i].name, "ws-val"),
        cmd("->", () => inStep(1)),
        term("out_to", "ws-sub"),
        cmd("<-", () => outStep(-25)),
        term(`${v.zoomMax}%`, "ws-val"),
        cmd("->", () => outStep(25)),
      );
    } else {
      this.zoomSteppers(zoom, v, set);
    }
    const hint = this.row("// controls", [], "", () => {});
    hint.append(term(this.item?.builtin ? "left_drag: turn | wheel: zoom" : "left_drag: turn | wheel: zoom (scenes that use the view)", "ws-dim"));
  }

  private autoRotateRow(v: ViewSettings, set: (patch: Partial<ViewSettings>) => void) {
    const spin = this.row("// auto_rotate", [], "", () => {});
    spin.append(cmd(`${v.autoRotate ? "[x]" : "[ ]"} on`, () => set({ autoRotate: !v.autoRotate }), v.autoRotate ? "on" : ""));
    if (v.autoRotate) {
      const step = (d: number) => set({ speed: Math.max(1, Math.min(30, v.speed + d)) });
      spin.append(cmd("<-", () => step(-1)), term(`${v.speed}°/s`, "ws-val"), cmd("->", () => step(1)), term("// after 3s idle", "ws-dim"));
    }
  }

  private zoomSteppers(zoom: HTMLElement, v: ViewSettings, set: (patch: Partial<ViewSettings>) => void) {
    const minStep = (d: number) => set({ zoomMin: Math.max(10, Math.min(100, v.zoomMin + d)) });
    const maxStep = (d: number) => set({ zoomMax: Math.max(100, Math.min(500, v.zoomMax + d)) });
    zoom.append(
      term("min", "ws-sub"),
      cmd("<-", () => minStep(-10)),
      term(`${v.zoomMin}%`, "ws-val"),
      cmd("->", () => minStep(10)),
      term("max", "ws-sub"),
      cmd("<-", () => maxStep(-25)),
      term(`${v.zoomMax}%`, "ws-val"),
      cmd("->", () => maxStep(25)),
    );
  }

  // ---------- [planet]: a built-in scene's own settings ----------

  private sceneRows(id: string, scene: BuiltinScene) {
    const sc = this.sceneOf(id);
    const values = sceneValues(scene, sc);
    const motion: Record<string, Motion> = { ...(sc.motion ?? {}) };
    const save = (next: SceneSettings) => this.host.set(id, { scene: next });
    // Presets: the chosen one pinned; "custom" when the settings were changed by hand.
    if (scene.presets.length) {
      const match = matchingPreset(scene, sc);
      const choices = scene.presets.map((p) => ({ id: p.id, name: p.id }));
      this.pickRow("// preset", match ? choices : [{ id: "", name: "custom" }, ...choices], match ?? "", (pid) => {
        const p = scene.presets.find((x) => x.id === pid);
        if (!p) return;
        this.motionKey = null;
        save({ ...sc, params: { ...p.values }, motion: structuredClone(p.motion ?? {}) });
      });
    }
    // Choices get a row each; switches and ./commands go on the end of the first rows.
    const opts = sceneOptions(scene, sc);
    const setOpt = (key: string, v: string | boolean) => {
      const cur = this.sceneOf(id);
      save({ ...cur, options: { ...sceneOptions(scene, cur), [key]: v } });
      this.render();
    };
    const rows: HTMLElement[] = [];
    for (const o of scene.options ?? []) {
      if (!o.choices) continue;
      rows.push(this.row(`// ${o.label}`, o.choices.map((c) => ({ id: c, name: c })), String(opts[o.key]), (v) => setOpt(o.key, v)));
    }
    const extras: HTMLElement[] = [];
    for (const o of scene.options ?? []) {
      if (o.choices) continue;
      const on = !!opts[o.key];
      extras.push(cmd(`${on ? "[x]" : "[ ]"} ${o.label}`, () => setOpt(o.key, !on), on ? "on" : ""));
    }
    for (const c of scene.commands ?? []) extras.push(cmd(`./${c}`, () => this.host.sceneCommand?.(id, c)));
    extras.forEach((e, i) => {
      const r = rows[i] ?? rows[rows.length - 1] ?? this.row("//", [], "", () => {});
      if (!rows.length) rows.push(r);
      e.classList.add("ws-extra");
      r.append(e);
    });
    // Two sliders a line, the first one's name as the row label.
    const ps = scene.params;
    for (let i = 0; i < ps.length; i += 2) {
      const r = document.createElement("div");
      r.className = "ws-row ws-sliders";
      r.append(term(`// ${ps[i].label}`, "ws-label"));
      for (const p of ps.slice(i, i + 2)) {
        if (p !== ps[i]) r.append(term(p.label, "ws-sub"));
        r.append(this.sceneSlider(id, p, values, motion));
      }
      if (i + 1 >= ps.length) {
        // A lone slider keeps the same width as the ones above it.
        const gap = term(ps[i - 1]?.label ?? "", "ws-sub");
        gap.style.visibility = "hidden";
        const pad = document.createElement("span");
        pad.className = "ws-slider";
        r.append(gap, pad);
      }
      this.body.append(r);
    }
    this.motionLine(id, scene, values, motion);
  }

  private sceneSlider(id: string, p: SceneParam, values: Record<string, number>, motion: Record<string, Motion>) {
    const wrap = document.createElement("span");
    wrap.className = "ws-slider";
    const val = term("", "ws-val");
    const show = (v: number) => setTerm(val, `${fmtNum(v, p.step)}${p.unit}`);
    const next = (v: number): SceneSettings => ({ ...this.sceneOf(id), params: { ...values, [p.key]: v } });
    const slider = new Slider(
      p,
      values[p.key],
      (v) => {
        show(v);
        this.host.previewScene?.(id, next(v));
        const m = motion[p.key];
        if (motionOn(m)) slider.setBand([Math.max(p.min, v - m.amount), Math.min(p.max, v + m.amount)]);
      },
      (v) => {
        this.host.set(id, { scene: next(v) });
        this.render();
      },
    );
    const m = motion[p.key];
    if (motionOn(m)) {
      slider.setBand([Math.max(p.min, values[p.key] - m.amount), Math.min(p.max, values[p.key] + m.amount)]);
      this.liveSliders.push({ key: p.key, slider });
    }
    show(values[p.key]);
    const on = !!m?.on;
    const sel = this.motionKey === p.key;
    const tog = cmd("[~]", () => {
      const sc = this.sceneOf(id);
      const cur = sc.motion?.[p.key];
      if (cur?.on && !sel) {
        this.motionKey = p.key; // on already: show it on the motion line
        this.render();
        return;
      }
      const mo = { ...(sc.motion ?? {}) };
      mo[p.key] = cur ? { ...cur, on: !cur.on } : defaultMotion(p);
      this.motionKey = mo[p.key].on ? p.key : null;
      this.host.set(id, { scene: { ...sc, motion: mo } });
      this.render();
    }, on ? "on" : "");
    tog.title = "motion";
    wrap.append(slider.el, val, tog);
    return wrap;
  }

  /** One line for the motion of the chosen setting (its [~]). */
  private motionLine(id: string, scene: BuiltinScene, values: Record<string, number>, motion: Record<string, Motion>) {
    const line = this.row("// motion", [], "", () => {});
    const p = scene.params.find((x) => x.key === this.motionKey);
    const m = p && motion[p.key];
    if (!p || !m?.on) {
      line.append(term("click [~] by a setting to make it move", "ws-dim"));
      return;
    }
    const set = (patch: Partial<Motion>) => {
      const sc = this.sceneOf(id);
      this.host.set(id, { scene: { ...sc, motion: { ...(sc.motion ?? {}), [p.key]: { ...m, ...patch } } } });
      this.render();
    };
    line.append(term(p.label, "ws-val"));
    for (const sh of MOTION_SHAPES) {
      const on = sh === m.shape;
      line.append(cmd(on ? `[${sh}]` : sh, () => !on && set({ shape: sh }), on ? "on" : ""));
    }
    const si = Math.max(0, SPEEDS.findIndex((x) => x >= m.speed));
    const speed = (d: number) => set({ speed: SPEEDS[Math.max(0, Math.min(SPEEDS.length - 1, si + d))] });
    line.append(cmd("<-", () => speed(-1)), term(`${m.speed}s`, "ws-val"), cmd("->", () => speed(1)));
    const range = p.max - p.min;
    const aStep = Math.max(p.step, Math.round(range / 40 / p.step) * p.step);
    const amount = (d: number) => set({ amount: Number(Math.max(aStep, Math.min(range / 2, m.amount + d * aStep)).toFixed(4)) });
    line.append(term("±", "ws-sub"), cmd("<-", () => amount(-1)), term(`${fmtNum(m.amount, p.step)}${p.unit}`, "ws-val"), cmd("->", () => amount(1)));
    const off = (d: number) => set({ offset: Math.round((((m.offset + d) % 1) + 1) % 1 * 10) / 10 });
    line.append(term("offset", "ws-sub"), cmd("<-", () => off(-0.1)), term(`${Math.round(m.offset * 100)}%`, "ws-val"), cmd("->", () => off(0.1)));
    void values;
  }

  /** Moving settings: their slider thumbs follow the live value (~30 times a second). */
  private tickLive() {
    clearInterval(this.liveTimer);
    if (!this.liveSliders.length || !this.item) return;
    const id = this.item.id;
    this.liveTimer = window.setInterval(() => {
      if (!this.el.isConnected || this.el.classList.contains("gone") || this.item?.id !== id) {
        clearInterval(this.liveTimer);
        return;
      }
      for (const { key, slider } of this.liveSliders) slider.setLive(this.host.liveScene?.(id, key) ?? null);
    }, 33);
  }

  private wallpaperRows(id: string) {
    const s = this.host.get(id);
    this.pickRow("// effect", [{ id: "", name: "none" }, ...this.host.effects()], s.effect ?? "", (v) => this.host.set(id, { effect: v }));
    const ts = [{ id: "", name: "quick_fade" }, ...this.host.transitions()];
    this.pickRow("// entrance", ts, s.entrance ?? "", (v) => this.host.set(id, { entrance: v }));
    this.pickRow("// exit", ts, s.exit ?? "", (v) => this.host.set(id, { exit: v }));
    const connect = s.connect ?? "sequence";
    const conn = this.row("// connect", [{ id: "sequence", name: "sequence" }, { id: "overlap", name: "overlap" }], connect, (v) =>
      this.host.set(id, { connect: v as WallpaperSettings["connect"] }),
    );
    if (connect === "overlap") {
      // How much of the exit the next entrance overlaps, in 10% steps.
      const now = s.overlap ?? 0.5;
      const step = (d: number) => {
        this.host.set(id, { overlap: Math.max(OVERLAP_STEP, Math.min(1, Math.round((now + d) * 10) / 10)) });
        this.render();
      };
      conn.append(cmd("<-", () => step(-OVERLAP_STEP)), term(`${Math.round(now * 100)}%`, "ws-val"), cmd("->", () => step(OVERLAP_STEP)));
    }
    const fit = this.row("// fit", FITS.map((f) => ({ id: f, name: f })), this.host.fit(id), (v) => this.host.setFit(id, v as FitMode));
    if (this.item?.kind === "video") {
      // Loop blend: crossfade the video's last moment into its first (imperfect loops). On the
      // fit line, so a video's panel is no taller than an image's.
      const b = { on: false, length: DEFAULT_LOOP_BLEND, ...s.loopBlend };
      const loop = fit;
      loop.append(
        term("// loop", "ws-sub"),
        cmd(`${b.on ? "[x]" : "[ ]"} blend`, () => {
          this.host.set(id, { loopBlend: { ...b, on: !b.on } });
          this.render();
        }, b.on ? "on" : ""),
      );
      if (b.on) {
        const step = (d: number) => {
          this.host.set(id, { loopBlend: { ...b, length: Math.max(LOOP_STEP, Math.min(5, b.length + d)) } });
          this.render();
        };
        loop.append(cmd("<-", () => step(-LOOP_STEP)), term(`${b.length.toFixed(2)}s`, "ws-val"), cmd("->", () => step(LOOP_STEP)));
      }
    }
  }

  private presentationRows(folder: string) {
    const p = this.host.presentation(folder);
    const set = (patch: Partial<PresentationSettings>) => this.host.setPresentation(folder, patch);
    this.pickRow("// transition", [{ id: "", name: "own" }, ...this.host.transitions()], p.transition ?? "", (v) => set({ transition: v }));
    const secs = p.interval ?? DEFAULT_CYCLE;
    const cycle = this.row(
      "// cycle",
      CYCLE_PRESETS.map((s) => ({ id: String(s), name: cycleLabel(s) })),
      String(secs),
      (v) => set({ interval: Number(v) }),
      true,
    );
    const step = (dir: 1 | -1) => {
      set({ interval: stepCycle(secs, dir) });
      this.render();
    };
    cycle.append(cmd("<-", () => step(-1)), term(cycleLabel(secs), "ws-val"), cmd("->", () => step(1)));
    this.row("// order", [{ id: "in_order", name: "in_order" }, { id: "shuffle", name: "shuffle" }], p.order ?? "in_order", (v) =>
      set({ order: v as PresentationSettings["order"] }),
    );
    const videos = this.row("// videos", [], "", () => {});
    const on = !!p.videoToEnd;
    videos.append(
      cmd(`${on ? "[x]" : "[ ]"} play_to_end`, () => {
        set({ videoToEnd: !on });
        this.render();
      }, on ? "on" : ""),
    );
  }

  /**
   * A preset row: the chosen one pinned in a rimmed box, the rest on one line that scrolls
   * sideways. An unknown value (a deleted preset) pins the first choice.
   */
  private pickRow(label: string, choices: Choice[], value: string, pick: (id: string) => void) {
    const r = document.createElement("div");
    r.className = "ws-row";
    const known = choices.find((c) => c.id === value) ?? choices[0];
    const pin = document.createElement("span");
    pin.className = "ws-pin t";
    setTerm(pin, known?.name ?? "-");
    pin.title = known?.name ?? "";
    const strip = document.createElement("div");
    strip.className = "ws-strip";
    for (const c of choices) {
      if (c === known) continue;
      strip.append(
        cmd(c.name, () => {
          pick(c.id);
          this.render();
        }),
      );
    }
    const by = (px: number) => strip.scrollBy({ left: px, behavior: "smooth" });
    const page = () => Math.max(120, strip.clientWidth * 0.7);
    const left = cmd("<-", () => by(-page()));
    const right = cmd("->", () => by(page()));
    const nav = document.createElement("span");
    nav.className = "ws-nav";
    nav.append(left, right);
    r.addEventListener("wheel", (e) => {
      e.stopPropagation();
      by((e.deltaY || e.deltaX) > 0 ? 160 : -160);
    });
    const update = () => {
      const max = strip.scrollWidth - strip.clientWidth;
      const over = max > 2;
      const at = strip.scrollLeft;
      nav.style.visibility = over ? "" : "hidden";
      strip.classList.toggle("more-left", over && at > 2);
      strip.classList.toggle("more-right", over && at < max - 2);
      left.disabled = !(over && at > 2);
      right.disabled = !(over && at < max - 2);
    };
    strip.addEventListener("scroll", update, { passive: true });
    new ResizeObserver(update).observe(strip);
    requestAnimationFrame(update);
    r.append(term(label, "ws-label"), pin, strip, nav);
    this.body.append(r);
  }

  /** A label and a chip per choice; the chosen one reads [name]. An unknown value marks the
   *  first choice (a deleted preset = none), unless `exact` (a cycle set by the steppers). */
  private row(label: string, choices: Choice[], value: string, pick: (id: string) => void, exact = false): HTMLElement {
    const r = document.createElement("div");
    r.className = "ws-row";
    r.append(term(label, "ws-label"));
    const chips = document.createElement("div");
    chips.className = "ws-chips";
    const known = choices.some((c) => c.id === value) ? value : exact ? null : choices[0]?.id;
    for (const c of choices) {
      const on = c.id === known;
      chips.append(
        cmd(on ? `[${c.name}]` : c.name, () => {
          if (on) return;
          pick(c.id);
          this.render();
        }, on ? "on" : ""),
      );
    }
    r.append(chips);
    this.body.append(r);
    return chips;
  }
}
