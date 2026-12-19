// The library panels that rise from the control pill.
//
// Effects library: saved presets as cards with a still preview of the current media through
// each one. A place to make and edit presets: click a card to pick it, then "./edit" (the
// mixer), "./duplicate" or "./delete" (asks for a second click); "+ new". Wallpapers choose
// their preset in their own ./settings (carousel); editing a preset changes every wallpaper
// using it.
//
// Modules library: every module; click to add it to this monitor, click again to remove.
// The dot grid is up while it is open; drag modules on the wallpaper; "> done" closes.
import type { Preset } from "../render/effects/types";
import { findFx, timeline } from "../render/transitions/registry";
import type { TransitionPreset } from "../render/transitions/types";
import { seconds } from "./transition_editor";
import { MODULES } from "../modules/registry";
import { cmd, setTerm, term } from "./term";
import { Slider } from "./controls";

/**
 * Makes a library's card row scroll (mouse wheel, or click <- / ->) and returns its cue:
 * `// scroll <- [####........] ->`, hidden when every card fits. The row's edges fade where
 * there are more cards past them.
 */
function scrollable(shelf: HTMLElement): HTMLElement {
  const cue = document.createElement("div");
  cue.className = "scroll-cue";
  const by = (px: number) => shelf.scrollBy({ left: px, behavior: "smooth" });
  const page = () => Math.max(200, shelf.clientWidth * 0.8);
  const left = cmd("<-", (e) => (e.stopPropagation(), by(-page())));
  const right = cmd("->", (e) => (e.stopPropagation(), by(page())));
  // [....####........]: dots dim, the thumb (what's in view) brighter.
  const track = document.createElement("span");
  track.className = "t scroll-track";
  const parts = ["[", "", "", "", "]"].map((text, i) => {
    const p = document.createElement("span");
    p.className = i === 2 ? "thumb" : "sym";
    p.textContent = text;
    track.append(p);
    return p;
  });
  cue.append(term("// scroll", "lib-label"), left, track, right);
  // Vertical wheel scrolls the row sideways.
  shelf.addEventListener("wheel", (e) => {
    e.stopPropagation();
    by((e.deltaY || e.deltaX) > 0 ? 240 : -240);
  });
  const SLOTS = 16;
  const update = () => {
    const max = shelf.scrollWidth - shelf.clientWidth;
    const over = max > 2;
    const at = shelf.scrollLeft;
    cue.style.visibility = over ? "" : "hidden";
    shelf.classList.toggle("more-left", over && at > 2);
    shelf.classList.toggle("more-right", over && at < max - 2);
    left.disabled = !(over && at > 2);
    right.disabled = !(over && at < max - 2);
    const thumb = Math.max(2, Math.min(SLOTS, Math.round((SLOTS * shelf.clientWidth) / Math.max(1, shelf.scrollWidth))));
    const pos = over ? Math.round((SLOTS - thumb) * (at / max)) : 0;
    parts[1].textContent = ".".repeat(pos);
    parts[2].textContent = "#".repeat(thumb);
    parts[3].textContent = ".".repeat(SLOTS - thumb - pos);
  };
  shelf.addEventListener("scroll", update, { passive: true });
  new ResizeObserver(update).observe(shelf);
  new MutationObserver(update).observe(shelf, { childList: true });
  requestAnimationFrame(update);
  return cue;
}


export interface EffectsLibraryHost {
  presets(): Preset[];
  /** The preset the wallpaper on screen uses ("" = none): picked first, marked [in_use]. */
  current(): string;
  create(): void;
  edit(id: string): void;
  /** Returns the copy's id. */
  duplicate(id: string): string | undefined;
  remove(id: string): void;
  /** Still preview of the current media through these layers (null: no media yet). */
  preview(preset: Preset): HTMLCanvasElement | null;
  onClose(): void;
}

/** Previews are kept per preset + media for the session, so reopening is instant. */
const previewCache = new Map<string, HTMLCanvasElement>();

export class EffectsLibrary {
  private panel = document.createElement("section");
  private catcher = document.createElement("div");
  private shelf = document.createElement("div");
  private count = term("");
  private editBtn: HTMLButtonElement;
  private dupBtn: HTMLButtonElement;
  private delBtn: HTMLButtonElement;
  private confirmTimer = 0;
  private closed = false;
  private queue = 0;
  private picked: string | null;

  constructor(root: HTMLElement, private host: EffectsLibraryHost, private mediaKey: string, picked: string | null = null) {
    this.picked = picked ?? (host.current() || null);
    this.catcher.className = "catcher";
    this.catcher.addEventListener("click", () => this.close());
    this.catcher.addEventListener("mousedown", (e) => (e.button === 3 || e.button === 4) && this.close());
    this.panel.className = "library glass";
    this.panel.addEventListener("click", (e) => e.stopPropagation());
    this.panel.addEventListener("mousedown", (e) => e.stopPropagation());

    const head = document.createElement("div");
    head.className = "head";
    const title = document.createElement("div");
    title.style.cssText = "display:flex;gap:10px";
    title.append(term("// effects.library"), this.count);
    const actions = document.createElement("div");
    actions.className = "actions";
    this.editBtn = cmd("./edit", () => this.picked && this.host.edit(this.picked));
    this.dupBtn = cmd("./duplicate", () => {
      if (!this.picked) return;
      this.picked = this.host.duplicate(this.picked) ?? this.picked;
      this.render();
    });
    this.delBtn = cmd("./delete", () => this.onDelete());
    actions.append(cmd("+ new", () => this.host.create()), this.editBtn, this.dupBtn, this.delBtn);
    head.append(title, actions);

    this.shelf.className = "shelf";
    const foot = document.createElement("div");
    foot.className = "lib-row";
    // Same bottom line as the transitions library: the panels match (user asked).
    foot.append(term("// a preset is a stack of layers; each wallpaper picks one in its ./settings", "lib-label"), scrollable(this.shelf));
    this.panel.append(head, this.shelf, foot);
    root.append(this.catcher, this.panel);
    this.render();
  }

  render() {
    if (this.closed) return;
    const presets = this.host.presets();
    if (!presets.some((p) => p.id === this.picked)) this.picked = presets[0]?.id ?? null;
    setTerm(this.count, `[${presets.length}]`);
    for (const b of [this.editBtn, this.dupBtn, this.delBtn]) b.disabled = !this.picked;
    this.shelf.innerHTML = "";
    const pending: [Preset, HTMLElement][] = [];
    for (const p of presets) {
      const c = this.card(p, p.id === this.picked);
      this.shelf.append(c);
      pending.push([p, c.querySelector(".thumb")!]);
    }
    this.shelf.querySelector(".on")?.scrollIntoView({ block: "nearest", inline: "nearest" });
    // Render previews one per frame so opening the panel never stutters.
    cancelAnimationFrame(this.queue);
    const next = () => {
      if (this.closed) return;
      const item = pending.shift();
      if (!item) return;
      const [p, thumb] = item;
      const key = `${this.mediaKey}|${JSON.stringify(p.layers)}`;
      let canvas = previewCache.get(key);
      if (!canvas) {
        canvas = this.host.preview(p) ?? undefined;
        if (canvas) previewCache.set(key, canvas);
      }
      if (canvas) {
        const copy = document.createElement("canvas");
        copy.width = canvas.width;
        copy.height = canvas.height;
        copy.getContext("2d")!.drawImage(canvas, 0, 0);
        thumb.replaceChildren(copy);
      }
      this.queue = requestAnimationFrame(next);
    };
    this.queue = requestAnimationFrame(next);
  }

  private card(p: Preset, on: boolean) {
    const b = document.createElement("button");
    b.className = "preset-card";
    b.classList.toggle("on", on);
    const thumb = document.createElement("div");
    thumb.className = "thumb";
    const name = term(`${on ? "> " : ""}${p.name}`, "name", "div");
    const layers = p.layers.length;
    const inUse = p.id === this.host.current() ? " | in_use" : "";
    const meta = term(`${layers} layer${layers === 1 ? "" : "s"}${inUse}`, "meta", "div");
    b.append(thumb, name, meta);
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      this.picked = p.id;
      this.render();
    });
    return b;
  }

  private onDelete() {
    const id = this.picked;
    if (!id) return;
    if (this.delBtn.dataset.armed) {
      clearTimeout(this.confirmTimer);
      delete this.delBtn.dataset.armed;
      setTerm(this.delBtn, "./delete");
      this.host.remove(id);
      this.render();
      return;
    }
    this.delBtn.dataset.armed = "1";
    setTerm(this.delBtn, "> confirm_delete");
    this.confirmTimer = window.setTimeout(() => {
      delete this.delBtn.dataset.armed;
      setTerm(this.delBtn, "./delete");
    }, 3000);
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    cancelAnimationFrame(this.queue);
    clearTimeout(this.confirmTimer);
    this.catcher.remove();
    this.panel.remove();
    this.host.onClose();
  }
}

export interface TransitionsLibraryHost {
  presets(): TransitionPreset[];
  create(): void;
  edit(id: string): void;
  duplicate(id: string): string | null;
  remove(id: string): void;
  /** Play it on the wallpaper: exit, then entrance. */
  preview(id: string): void;
  onClose(): void;
}

/**
 * Transitions library: saved transition presets, each card a small ASCII timeline of its
 * layers. Click a card to pick it; the commands act on the picked one. Wallpapers choose
 * their entrance and exit in their own settings (the carousel's ./settings), not here.
 */
export class TransitionsLibrary {
  private panel = document.createElement("section");
  private catcher = document.createElement("div");
  private shelf = document.createElement("div");
  private count = term("");
  private picked: string | null = null;
  private buttons: HTMLButtonElement[] = [];
  private delBtn: HTMLButtonElement;
  private confirmTimer = 0;
  private closed = false;

  constructor(root: HTMLElement, private host: TransitionsLibraryHost, picked: string | null = null) {
    this.picked = picked;
    this.catcher.className = "catcher";
    this.catcher.addEventListener("click", () => this.close());
    this.catcher.addEventListener("mousedown", (e) => (e.button === 3 || e.button === 4) && this.close());
    this.panel.className = "library glass";
    this.panel.addEventListener("click", (e) => e.stopPropagation());
    this.panel.addEventListener("mousedown", (e) => e.stopPropagation());

    const head = document.createElement("div");
    head.className = "head";
    const title = document.createElement("div");
    title.style.cssText = "display:flex;gap:10px";
    title.append(term("// transitions.library"), this.count);
    const actions = document.createElement("div");
    actions.className = "actions";
    const on = (f: (id: string) => void) => () => this.picked && f(this.picked);
    this.delBtn = cmd("./delete", () => this.onDelete());
    this.buttons = [
      cmd("./preview", on((id) => this.host.preview(id))),
      cmd("./edit", on((id) => this.host.edit(id))),
      cmd("./duplicate", on((id) => {
        this.picked = this.host.duplicate(id) ?? this.picked;
        this.render();
      })),
      this.delBtn,
    ];
    actions.append(cmd("+ new", () => this.host.create()), ...this.buttons);
    head.append(title, actions);

    this.shelf.className = "shelf";
    const foot = document.createElement("div");
    foot.className = "lib-row";
    foot.append(term("// a preset plays as an entrance; as an exit it runs backwards", "lib-label"), scrollable(this.shelf));
    this.panel.append(head, this.shelf, foot);
    root.append(this.catcher, this.panel);
    this.render();
  }

  render() {
    if (this.closed) return;
    const presets = this.host.presets();
    if (!presets.some((p) => p.id === this.picked)) this.picked = presets[0]?.id ?? null;
    setTerm(this.count, `[${presets.length}]`);
    for (const b of this.buttons) b.disabled = !this.picked;
    this.shelf.innerHTML = "";
    for (const p of presets) this.shelf.append(this.card(p, p.id === this.picked));
    this.shelf.querySelector(".on")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  private card(p: TransitionPreset, on: boolean) {
    const b = document.createElement("button");
    b.className = "preset-card";
    b.classList.toggle("on", on);
    const thumb = document.createElement("div");
    thumb.className = "thumb t-thumb";
    const { spans, total } = timeline(p);
    const CELLS = 8;
    for (const s of spans.slice(0, 4)) {
      const a = total ? Math.round((s.start / total) * CELLS) : 0;
      const z = total ? Math.max(a + 1, Math.round((s.end / total) * CELLS)) : 1;
      const bar = ".".repeat(a) + "#".repeat(Math.min(CELLS, z) - a) + ".".repeat(Math.max(0, CELLS - z));
      const line = document.createElement("div");
      line.className = "t-line";
      line.append(term((findFx(s.layer.fx)?.name ?? s.layer.fx).slice(0, 14), "t-name"), term(`[${bar}]`));
      thumb.append(line);
    }
    if (spans.length > 4) thumb.append(term(`+${spans.length - 4} more`, "", "div"));
    if (!spans.length) thumb.append(term("// empty", "", "div"));
    const n = p.layers.length;
    b.append(thumb, term(`${on ? "> " : ""}${p.name}`, "name", "div"), term(`${n} layer${n === 1 ? "" : "s"} | ${seconds(total)}`, "meta", "div"));
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      this.picked = p.id;
      this.render();
    });
    return b;
  }

  private onDelete() {
    const id = this.picked;
    if (!id) return;
    if (this.delBtn.dataset.armed) {
      clearTimeout(this.confirmTimer);
      delete this.delBtn.dataset.armed;
      setTerm(this.delBtn, "./delete");
      this.host.remove(id);
      this.render();
      return;
    }
    this.delBtn.dataset.armed = "1";
    setTerm(this.delBtn, "> confirm_delete");
    this.confirmTimer = window.setTimeout(() => {
      delete this.delBtn.dataset.armed;
      setTerm(this.delBtn, "./delete");
    }, 3000);
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.confirmTimer);
    this.catcher.remove();
    this.panel.remove();
    this.host.onClose();
  }
}

/** Module card corner radius range (CSS px). */
const RADIUS_MAX = 40;

export interface ModulesLibraryHost {
  has(id: string): boolean;
  toggle(id: string): void;
  radius(): number;
  /** Applies live; `save` when the slider is let go. */
  setRadius(px: number, save: boolean): void;
  onDone(): void;
}

export class ModulesLibrary {
  private panel = document.createElement("section");
  private shelf = document.createElement("div");
  private radii = document.createElement("div");
  private radius: Slider;
  private radiusVal = term("");
  private closed = false;

  constructor(root: HTMLElement, private host: ModulesLibraryHost) {
    this.panel.className = "library glass";
    this.panel.addEventListener("click", (e) => e.stopPropagation());
    this.panel.addEventListener("mousedown", (e) => e.stopPropagation());
    const head = document.createElement("div");
    head.className = "head";
    const title = document.createElement("div");
    title.style.cssText = "display:flex;gap:10px";
    title.append(term("// modules.library"), term("[drag to move | touch to merge]"));
    head.append(title, cmd("> done", () => this.close(), "on"));
    this.shelf.className = "shelf";
    // Corner radius: a slider (live on the cards, saved when let go).
    this.radii.className = "lib-row";
    this.radius = new Slider({ min: 0, max: RADIUS_MAX, step: 1 }, this.host.radius(), () => this.setRadius(false), () => this.setRadius(true));
    this.radius.el.classList.add("lib-range");
    this.radiusVal.classList.add("lib-val");
    this.radii.append(term("// corner_radius", "lib-label"), this.radius.el, this.radiusVal, scrollable(this.shelf));
    this.showRadius();
    this.panel.append(head, this.shelf, this.radii);
    root.append(this.panel);
    this.render();
  }

  private setRadius(save: boolean) {
    this.host.setRadius(this.radius.value, save);
    this.showRadius();
  }

  private showRadius() {
    setTerm(this.radiusVal, `[${this.radius.value}px]`);
  }

  render() {
    if (this.closed) return;
    this.shelf.innerHTML = "";
    for (const m of MODULES) {
      const on = this.host.has(m.id);
      const b = document.createElement("button");
      b.className = "module-card";
      b.classList.toggle("on", on);
      const top = document.createElement("div");
      top.className = "row";
      top.append(term(`${on ? "> " : ""}${m.name}`, on ? "hi" : ""), term(`${m.w}x${m.h}`));
      b.append(top, term(on ? "[added]  ./remove" : "+ add", "", "div"));
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        this.host.toggle(m.id);
        this.render();
      });
      this.shelf.append(b);
    }
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.panel.remove();
    this.host.onDone();
  }
}
