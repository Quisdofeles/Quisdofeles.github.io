// The effect mixer: two glass cards on the screen edges, the wallpaper live in between.
//
//   left  — preset name (typing), the layer stack: add, drag to reorder, on/off, delete
//   right — the selected layer: opacity, blend mode, then every setting of its effect.
//           Every slider has a motion toggle [~] (v0.11, ../render/effects/motion.ts): the
//           setting then moves by itself around the slider's value; the thumb follows it.
//
// The wallpaper window comes in front of all apps while the mixer is open (the only place
// typing is allowed) and drops back behind the icons when it closes. Every change goes
// straight to the wallpaper through onChange; nothing is saved until "save".
import { EFFECTS, findEffect, newLayer, withDefaults } from "../render/effects/registry";
import { BLENDS, type EffectDef, type Layer, type Preset } from "../render/effects/types";
import { OPACITY_KEY, moveValue, motionOn, rangeOf, type Motion } from "../render/effects/motion";
import { cleanName } from "../effects/presets";
import { chipsControl, motionRangeControl, paramControl } from "./controls";
import { cmd, setTerm, term } from "./term";

export interface MixerHost {
  /** A setting changed: show it on the wallpaper now. */
  onChange(layers: Layer[]): void;
  onSave(preset: Preset): void;
  onCancel(): void;
  /** The wallpaper's motion clock (seconds), so live thumbs match what's on screen. */
  time(): number;
}

export class Mixer {
  private left = document.createElement("section");
  private right = document.createElement("section");
  private list = document.createElement("div");
  private addList: HTMLElement | null = null;
  private selected: string | null;
  private closed = false;
  /** Live thumbs of moving sliders, refreshed ~30 times a second while the mixer is open. */
  private tickers: (() => void)[] = [];
  private raf = 0;
  private lastTick = 0;
  private onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") this.cancel();
    else if (e.key === "s" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      this.save();
    }
  };

  constructor(root: HTMLElement, private draft: Preset, private isNew: boolean, private host: MixerHost) {
    this.selected = draft.layers[0]?.id ?? null;
    this.left.className = "mixer-card left glass";
    this.right.className = "mixer-card right glass";
    for (const c of [this.left, this.right]) {
      // Clicks inside the mixer never reach the wallpaper below.
      c.addEventListener("mousedown", (e) => e.stopPropagation());
      c.addEventListener("click", (e) => e.stopPropagation());
    }
    this.buildLeft();
    this.buildRight();
    root.append(this.left, this.right);
    window.addEventListener("keydown", this.onKey);
    const loop = (now: number) => {
      this.raf = requestAnimationFrame(loop);
      if (now - this.lastTick < 33) return;
      this.lastTick = now;
      for (const t of this.tickers) t();
    };
    this.raf = requestAnimationFrame(loop);
  }

  /** A slider with its motion toggle, for one numeric setting (or the layer's opacity). */
  private moving(layer: Layer, def: EffectDef, key: string, value: number, onInput: (v: number) => void) {
    const r = rangeOf(def, key)!;
    const ctl = motionRangeControl(key === OPACITY_KEY ? "opacity" : key, r, value, onInput, {
      get: () => layer.motion?.[key],
      set: (m: Motion) => {
        layer.motion = { ...layer.motion, [key]: m };
        this.host.onChange(this.draft.layers);
      },
      live: () => {
        const m = layer.motion?.[key];
        if (!motionOn(m)) return null;
        const center = key === OPACITY_KEY ? layer.opacity : Number(layer.params[key]);
        return moveValue(m, center, r.min, r.max, this.host.time(), layer.id + key);
      },
    });
    this.tickers.push(ctl.tick);
    return ctl.el;
  }

  // ---------- left: name + stack ----------
  private buildLeft() {
    const head = document.createElement("div");
    head.className = "head";
    head.append(term("// effect.mixer"), term(this.isNew ? "[new]" : "[edit]"));

    const scroll = document.createElement("div");
    scroll.className = "scroll";
    const nameLabel = term("// name", "section", "div");
    const field = document.createElement("label");
    field.className = "name-field";
    const input = document.createElement("input");
    input.value = this.draft.name;
    input.spellcheck = false;
    input.maxLength = 32;
    input.addEventListener("input", () => (this.draft.name = cleanName(input.value) || this.draft.name));
    input.addEventListener("blur", () => (input.value = this.draft.name));
    input.addEventListener("keydown", (e) => e.key === "Enter" && input.blur());
    field.append(term(">"), input);

    const layersLabel = document.createElement("div");
    layersLabel.className = "section row";
    layersLabel.style.cssText = "display:flex;justify-content:space-between";
    layersLabel.append(term("// layers"), term("[top → bottom]"));
    this.list.className = "layer-list";
    const add = cmd("+ add_layer", () => this.toggleAddList(scroll, add));
    add.style.marginTop = "8px";
    scroll.append(nameLabel, field, layersLabel, this.list, add);

    const foot = document.createElement("div");
    foot.className = "foot";
    foot.append(
      cmd("./cancel", () => this.cancel()),
      cmd("> save", () => this.save(), "on"),
    );
    this.left.append(head, scroll, foot);
    this.renderList();
  }

  private toggleAddList(scroll: HTMLElement, after: HTMLElement) {
    if (this.addList) {
      this.addList.remove();
      this.addList = null;
      return;
    }
    const box = document.createElement("div");
    box.className = "add-list";
    for (const def of EFFECTS) {
      box.append(
        cmd(`+ ${def.name}`, () => {
          const layer = newLayer(def.id);
          // New layers go on top (the end of the stack runs last).
          this.draft.layers.push(layer);
          this.selected = layer.id;
          box.remove();
          this.addList = null;
          this.changed(true);
        }),
      );
    }
    after.after(box);
    this.addList = box;
    scroll.scrollTop = scroll.scrollHeight;
  }

  /** The list shows the top layer first; the stack array runs bottom → top. */
  private renderList() {
    this.list.innerHTML = "";
    const layers = [...this.draft.layers].reverse();
    if (layers.length === 0) {
      this.list.append(term("// empty: add a layer below", "empty-note", "div"));
      return;
    }
    for (const layer of layers) {
      const def = findEffect(layer.effect);
      const row = document.createElement("div");
      row.className = "layer";
      row.classList.toggle("sel", layer.id === this.selected);
      row.classList.toggle("off", !layer.enabled);
      const grip = term("::", "grip");
      const tog = document.createElement("button");
      tog.className = "tog t";
      setTerm(tog, layer.enabled ? "[x]" : "[ ]");
      tog.title = layer.enabled ? "turn off" : "turn on";
      tog.addEventListener("click", (e) => {
        e.stopPropagation();
        layer.enabled = !layer.enabled;
        this.changed(false);
      });
      const name = term(`${layer.id === this.selected ? "> " : ""}${def?.name ?? layer.effect}`, "lname");
      const del = document.createElement("button");
      del.className = "del t";
      del.textContent = "x";
      del.title = "delete layer";
      del.addEventListener("click", (e) => {
        e.stopPropagation();
        const i = this.draft.layers.indexOf(layer);
        this.draft.layers.splice(i, 1);
        if (this.selected === layer.id) this.selected = this.draft.layers[Math.min(i, this.draft.layers.length - 1)]?.id ?? null;
        this.changed(true);
      });
      row.append(grip, tog, name, del);
      row.addEventListener("click", () => {
        if (this.selected === layer.id) return;
        this.selected = layer.id;
        this.renderList();
        this.buildRight();
      });
      grip.addEventListener("mousedown", (e) => this.startReorder(e, layer, row));
      this.list.append(row);
    }
  }

  /** Drag a layer by its grip; a white line shows where it will land. */
  private startReorder(e: MouseEvent, layer: Layer, row: HTMLElement) {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const rows = [...this.list.querySelectorAll<HTMLElement>(".layer")];
    const from = rows.indexOf(row);
    let to = from;
    const line = document.createElement("div");
    line.className = "drop-line";
    row.classList.add("drag");
    const move = (ev: MouseEvent) => {
      to = rows.length;
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i].getBoundingClientRect();
        if (ev.clientY < r.top + r.height / 2) {
          to = i;
          break;
        }
      }
      const before = rows[to];
      if (before) before.before(line);
      else rows[rows.length - 1].after(line);
    };
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      line.remove();
      row.classList.remove("drag");
      // Rows are shown top-first; convert to the bottom-first stack.
      const shown = [...this.draft.layers].reverse();
      const target = to > from ? to - 1 : to;
      if (target !== from) {
        shown.splice(from, 1);
        shown.splice(target, 0, layer);
        this.draft.layers = shown.reverse();
        this.changed(false);
      } else this.renderList();
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  }

  // ---------- right: selected layer ----------
  private buildRight() {
    this.right.innerHTML = "";
    this.tickers = [];
    const layer = this.draft.layers.find((l) => l.id === this.selected);
    const def = layer ? findEffect(layer.effect) : undefined;
    const head = document.createElement("div");
    head.className = "head";
    const index = layer ? this.draft.layers.length - this.draft.layers.indexOf(layer) : 0;
    head.append(term(`// ${def?.name ?? "layer"}`), term(layer ? `[${index}/${this.draft.layers.length}]` : "[-]"));
    const scroll = document.createElement("div");
    scroll.className = "scroll";
    this.right.append(head, scroll);
    if (!layer || !def) {
      scroll.append(term("// pick a layer on the left, or add one", "empty-note", "div"));
      return;
    }
    scroll.append(term("// layer", "section", "div"));
    scroll.append(
      this.moving(layer, def, OPACITY_KEY, layer.opacity, (v) => {
        layer.opacity = v;
        this.host.onChange(this.draft.layers);
      }),
      chipsControl("blend", BLENDS, layer.blend, (v) => {
        layer.blend = v as Layer["blend"];
        this.host.onChange(this.draft.layers);
      }),
    );
    scroll.append(term("// settings", "section", "div"));
    const params = withDefaults(def, layer.params);
    layer.params = params;
    for (const p of def.params) {
      if (p.when && !p.when(params)) continue;
      if (p.type === "range") {
        scroll.append(
          this.moving(layer, def, p.key, Number(params[p.key]), (v) => {
            params[p.key] = v;
            this.host.onChange(this.draft.layers);
          }),
        );
        continue;
      }
      scroll.append(
        paramControl(p, params[p.key], (v) => {
          params[p.key] = v;
          this.host.onChange(this.draft.layers);
          // A choice can show or hide other settings (charset → custom_chars).
          if (p.type === "select" || p.type === "toggle") {
            if (def.params.some((q) => q.when)) {
              const top = scroll.scrollTop;
              this.buildRight();
              this.right.querySelector(".scroll")!.scrollTop = top;
            }
          }
        }),
      );
    }
  }

  private changed(rebuildRight: boolean) {
    this.renderList();
    if (rebuildRight) this.buildRight();
    this.host.onChange(this.draft.layers);
  }

  private save() {
    if (this.closed) return;
    this.close();
    this.host.onSave(this.draft);
  }

  private cancel() {
    if (this.closed) return;
    this.close();
    this.host.onCancel();
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    cancelAnimationFrame(this.raf);
    window.removeEventListener("keydown", this.onKey);
    this.left.remove();
    this.right.remove();
  }
}
