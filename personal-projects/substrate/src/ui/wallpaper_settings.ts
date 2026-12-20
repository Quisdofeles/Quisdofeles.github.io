// Settings for the carousel's centre card: a glass panel under it (./settings). Two tabs:
//
//   [wallpaper]      one wallpaper's own settings
//     // effect    |bloom|  none ascii matrix crt ...   <- ->
//     // entrance  |quick_fade|  ascii_ramp glitch_slice ...   <- ->
//     // exit      |quick_fade|  ...
//     // connect   [sequence] overlap   <- 50% ->
//     // fit       [fill] fit stretch   // loop [x] blend <- 1.00s ->   (loop: videos only)
//                   (3D models have no fit row: always per monitor, framed by the viewer)
//
//   [model]          3D models (.glb/.gltf) only (v0.12)
//     // lighting    [studio] showroom night flat
//     // background  black charcoal gray [gradient]
//     // spin        [x] auto_rotate <- 6°/s ->   [x] animation   (animation: animated files only)
//     // zoom        min <- 40% ->  max <- 250% ->
//     // quality     [100%] 75% 50%   [x] antialias
//
//   [presentation]   a folder's settings (a folder card, or an item inside one)
//     // transition  |own|  ascii_ramp ...       (own = each wallpaper's own transitions)
//     // cycle       [30s] 1m 5m 15m 1h   <- 5m ->
//     // order       [in_order] shuffle
//     // videos      [x] play_to_end
//
// A folder card has only the presentation tab, a top-level file only the wallpaper tab (and
// the model tab for a 3D model).
// Every row is click-only. Changes save at once (and show at once when it's on screen).
// The panel never grows with the number of presets (user asked, v0.11.1): a preset row shows
// the chosen one pinned in a rimmed box, and the others on ONE line that scrolls sideways
// (wheel, or <- ->, shown only when they don't fit; faded edges). Rows never wrap.
// Editing a preset (./effects, ./transitions) changes every wallpaper using it.
import { CYCLE_PRESETS, type FitMode, type MediaItem, type PresentationSettings, type WallpaperSettings } from "../bridge";
import { DEFAULT_MODEL, modelSettings, type ModelSettings } from "../render/sources/model";
import { cmd, setTerm, term } from "./term";

export interface SettingsHost {
  effects(): { id: string; name: string }[];
  transitions(): { id: string; name: string }[];
  get(media: string): WallpaperSettings;
  set(media: string, patch: Partial<WallpaperSettings>): void;
  fit(media: string): FitMode;
  setFit(media: string, fit: FitMode): void;
  presentation(folder: string): PresentationSettings;
  setPresentation(folder: string, patch: Partial<PresentationSettings>): void;
}

type Tab = "wallpaper" | "model" | "presentation";
type Choice = { id: string; name: string };

const FITS: FitMode[] = ["fill", "fit", "stretch"];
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
    this.item = item;
    if (item?.kind === "folder") this.tab = "presentation";
    else if (item && !item.folder && this.tab === "presentation") this.tab = "wallpaper";
    if (item && item.kind !== "model" && this.tab === "model") this.tab = "wallpaper";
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
    if (item.kind === "model") tabs.push("model");
    if (item.kind !== "folder" && item.folder) tabs.push("presentation");
    for (const t of tabs) {
      const on = t === this.tab;
      this.tabs.append(
        cmd(on ? `[${t}]` : t, () => {
          this.tab = t;
          this.render();
        }, on ? "on" : ""),
      );
    }
    if (this.tab === "presentation") this.presentationRows(item.kind === "folder" ? item.name : item.folder!);
    else if (this.tab === "model") this.modelRows(item.id);
    else this.wallpaperRows(item.id);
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
    if (this.item?.kind === "model") return; // always per monitor, framed by the viewer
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

  /** A 3D model's own settings: look, spin, zoom limits, quality. All live. */
  private modelRows(id: string) {
    const m = modelSettings(this.host.get(id).model);
    const set = (patch: Partial<ModelSettings>) => {
      this.host.set(id, { model: { ...m, ...patch } });
      this.render();
    };
    const opts = (names: string[]) => names.map((n) => ({ id: n, name: n }));
    this.row("// lighting", opts(["studio", "showroom", "night", "flat"]), m.lighting, (v) =>
      this.host.set(id, { model: { ...m, lighting: v as ModelSettings["lighting"] } }),
    );
    this.row("// background", opts(["black", "charcoal", "gray", "gradient"]), m.background, (v) =>
      this.host.set(id, { model: { ...m, background: v as ModelSettings["background"] } }),
    );
    const spin = this.row("// spin", [], "", () => {});
    spin.append(cmd(`${m.autoRotate ? "[x]" : "[ ]"} auto_rotate`, () => set({ autoRotate: !m.autoRotate }), m.autoRotate ? "on" : ""));
    if (m.autoRotate) {
      const step = (d: number) => set({ speed: Math.max(1, Math.min(45, m.speed + d)) });
      spin.append(cmd("<-", () => step(-1)), term(`${m.speed}°/s`, "ws-val"), cmd("->", () => step(1)));
    }
    if (this.item?.meta?.animations) {
      spin.append(cmd(`${m.animation ? "[x]" : "[ ]"} animation`, () => set({ animation: !m.animation }), m.animation ? "on" : ""));
    }
    const zoom = this.row("// zoom", [], "", () => {});
    const minStep = (d: number) => set({ zoomMin: Math.max(10, Math.min(100, m.zoomMin + d)) });
    const maxStep = (d: number) => set({ zoomMax: Math.max(100, Math.min(500, m.zoomMax + d)) });
    zoom.append(
      term("min", "ws-sub"),
      cmd("<-", () => minStep(-10)),
      term(`${m.zoomMin}%`, "ws-val"),
      cmd("->", () => minStep(10)),
      term("max", "ws-sub"),
      cmd("<-", () => maxStep(-25)),
      term(`${m.zoomMax}%`, "ws-val"),
      cmd("->", () => maxStep(25)),
    );
    const q = this.row("// quality", opts(["100%", "75%", "50%"]), `${m.scale}%`, (v) =>
      this.host.set(id, { model: { ...m, scale: parseInt(v) || DEFAULT_MODEL.scale } }),
    );
    q.append(cmd(`${m.aa ? "[x]" : "[ ]"} antialias`, () => set({ aa: !m.aa }), m.aa ? "on" : ""));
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
