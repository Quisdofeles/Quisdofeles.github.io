// The library panels that rise from the control pill.
//
// Effects library: saved presets as cards with a still preview of the current media through
// each one. Click a card to apply it. "+ new" / "./edit" open the mixer; "./duplicate";
// "./delete" asks for a second click.
//
// Modules library: every module; click to add it to this monitor, click again to remove.
// The dot grid is up while it is open; drag modules on the wallpaper; "> done" closes.
import type { Preset } from "../render/effects/types";
import { MODULES } from "../modules/registry";
import { cmd, setTerm, term } from "./term";


export interface EffectsLibraryHost {
  presets(): Preset[];
  current(): string;
  apply(id: string): void;
  create(): void;
  edit(id: string): void;
  duplicate(id: string): void;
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

  constructor(root: HTMLElement, private host: EffectsLibraryHost, private mediaKey: string) {
    this.catcher.className = "catcher";
    this.catcher.addEventListener("click", () => this.close());
    this.catcher.addEventListener("mousedown", (e) => e.button === 1 && this.close());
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
    this.editBtn = cmd("./edit", () => this.host.current() && this.host.edit(this.host.current()));
    this.dupBtn = cmd("./duplicate", () => this.host.current() && this.host.duplicate(this.host.current()));
    this.delBtn = cmd("./delete", () => this.onDelete());
    actions.append(cmd("+ new", () => this.host.create()), this.editBtn, this.dupBtn, this.delBtn);
    head.append(title, actions);

    this.shelf.className = "shelf";
    // Vertical wheel scrolls the row sideways.
    this.shelf.addEventListener("wheel", (e) => {
      e.stopPropagation();
      this.shelf.scrollBy({ left: (e.deltaY || e.deltaX) > 0 ? 200 : -200, behavior: "smooth" });
    });
    this.panel.append(head, this.shelf);
    root.append(this.catcher, this.panel);
    this.render();
  }

  render() {
    if (this.closed) return;
    const presets = this.host.presets();
    const current = this.host.current();
    setTerm(this.count, `[${presets.length}]`);
    for (const b of [this.editBtn, this.dupBtn, this.delBtn]) b.disabled = !current;
    this.shelf.innerHTML = "";
    this.shelf.append(this.card(null, current === ""));
    const pending: [Preset, HTMLElement][] = [];
    for (const p of presets) {
      const c = this.card(p, p.id === current);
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

  private card(p: Preset | null, on: boolean) {
    const b = document.createElement("button");
    b.className = "preset-card";
    b.classList.toggle("on", on);
    const thumb = document.createElement("div");
    thumb.className = "thumb";
    if (!p) {
      const none = document.createElement("div");
      none.className = "none";
      none.append(term("// raw_media"));
      thumb.append(none);
    }
    const name = term(`${on ? "> " : ""}${p ? p.name : "none"}`, "name", "div");
    const layers = p ? p.layers.length : 0;
    const meta = term(p ? `${layers} layer${layers === 1 ? "" : "s"}` : "no effect", "meta", "div");
    b.append(thumb, name, meta);
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      this.host.apply(p?.id ?? "");
      this.render();
    });
    return b;
  }

  private onDelete() {
    const id = this.host.current();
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

/** Corner radius steps for module cards (CSS px). */
export const RADII = [0, 6, 12, 22, 32];

export interface ModulesLibraryHost {
  has(id: string): boolean;
  toggle(id: string): void;
  radius(): number;
  setRadius(px: number): void;
  onDone(): void;
}

export class ModulesLibrary {
  private panel = document.createElement("section");
  private shelf = document.createElement("div");
  private radii = document.createElement("div");
  private closed = false;

  constructor(root: HTMLElement, private host: ModulesLibraryHost) {
    this.panel.className = "library glass";
    this.panel.addEventListener("click", (e) => e.stopPropagation());
    this.panel.addEventListener("mousedown", (e) => e.stopPropagation());
    const head = document.createElement("div");
    head.className = "head";
    const title = document.createElement("div");
    title.style.cssText = "display:flex;gap:10px";
    title.append(term("// modules.library"), term("[drag to move | _| to resize]"));
    head.append(title, cmd("> done", () => this.close(), "on"));
    this.shelf.className = "shelf";
    this.radii.className = "lib-row";
    this.panel.append(head, this.shelf, this.radii);
    root.append(this.panel);
    this.render();
  }

  render() {
    if (this.closed) return;
    this.radii.innerHTML = "";
    this.radii.append(term("// corner_radius", "lib-label"));
    const r = this.host.radius();
    for (const px of RADII) {
      const b = cmd(r === px ? `[${px}]` : String(px), (e) => {
        e.stopPropagation();
        this.host.setRadius(px);
        this.render();
      }, r === px ? "on" : "");
      this.radii.append(b);
    }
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
