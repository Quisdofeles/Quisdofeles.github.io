// The transition editor: the effect mixer's twin, for transition presets.
//
//   left  — preset name (typing), the layers in time order (add, drag to reorder, on/off,
//           delete) and an ASCII timeline of when each one runs
//   right — the selected layer: start (with / after the previous layer), duration, easing,
//           its own settings, and the wallpaper effect settings it animates; ./preview
//
// A preset is written as an ENTRANCE; as an exit it plays backwards. ./preview plays exit,
// then entrance, on the current wallpaper without switching. Like the mixer, the wallpaper
// comes in front of all apps while this is open (typing the name), and nothing is saved
// until "> save".
import { EFFECTS, findEffect } from "../render/effects/registry";
import type { ParamDef } from "../render/effects/types";
import { TRANSITIONS, findFx, fxParams, newTransitionLayer, timeline } from "../render/transitions/registry";
import { EASINGS, STARTS, type TransitionLayer, type TransitionPreset } from "../render/transitions/types";
import { cleanName } from "../effects/presets";
import { chipsControl, paramControl, rangeControl } from "./controls";
import { cmd, setTerm, term } from "./term";

export interface TransitionEditorHost {
  /** Play the draft on the wallpaper: exit, then entrance. */
  preview(draft: TransitionPreset): void;
  onSave(preset: TransitionPreset): void;
  onCancel(): void;
}

/** Longest layer the duration slider allows (ms). */
const MAX_MS = 8000;
const BAR_CELLS = 18;

export const seconds = (ms: number) => `${(ms / 1000).toFixed(ms % 1000 === 0 ? 0 : ms % 100 === 0 ? 1 : 2)}s`;

export class TransitionEditor {
  private left = document.createElement("section");
  private right = document.createElement("section");
  private list = document.createElement("div");
  private chart = document.createElement("div");
  private addList: HTMLElement | null = null;
  private selected: string | null;
  private closed = false;
  private onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") this.cancel();
    else if (e.key === "s" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      this.save();
    }
  };

  constructor(root: HTMLElement, private draft: TransitionPreset, private isNew: boolean, private host: TransitionEditorHost) {
    this.selected = draft.layers[0]?.id ?? null;
    this.left.className = "mixer-card left glass";
    this.right.className = "mixer-card right glass";
    for (const c of [this.left, this.right]) {
      c.addEventListener("mousedown", (e) => e.stopPropagation());
      c.addEventListener("click", (e) => e.stopPropagation());
    }
    this.buildLeft();
    this.buildRight();
    root.append(this.left, this.right);
    window.addEventListener("keydown", this.onKey);
  }

  // ---------- left: name, layers, timeline ----------
  private buildLeft() {
    const head = document.createElement("div");
    head.className = "head";
    head.append(term("// transition.editor"), term(this.isNew ? "[new]" : "[edit]"));

    const scroll = document.createElement("div");
    scroll.className = "scroll";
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
    layersLabel.append(term("// layers"), term("[first → last]"));
    this.list.className = "layer-list";
    const add = cmd("+ add_layer", () => this.toggleAddList(add));
    add.style.marginTop = "8px";
    this.chart.className = "t-chart";
    scroll.append(term("// name", "section", "div"), field, layersLabel, this.list, add, term("// timeline [entrance]", "section", "div"), this.chart);

    const foot = document.createElement("div");
    foot.className = "foot";
    foot.append(cmd("./cancel", () => this.cancel()), cmd("> save", () => this.save(), "on"));
    this.left.append(head, scroll, foot);
    this.renderList();
  }

  private toggleAddList(after: HTMLElement) {
    if (this.addList) {
      this.addList.remove();
      this.addList = null;
      return;
    }
    const box = document.createElement("div");
    box.className = "add-list";
    for (const fx of TRANSITIONS) {
      box.append(
        cmd(`+ ${fx.name}`, () => {
          const layer = newTransitionLayer(fx.id);
          // Added after the last one, so stacking two plays them one after the other.
          if (this.draft.layers.length) layer.start = "after_previous";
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
  }

  private renderList() {
    this.list.innerHTML = "";
    if (this.draft.layers.length === 0) {
      this.list.append(term("// empty: add a layer below", "empty-note", "div"));
    }
    this.draft.layers.forEach((layer, i) => {
      const fx = findFx(layer.fx);
      const row = document.createElement("div");
      row.className = "layer";
      row.classList.toggle("sel", layer.id === this.selected);
      row.classList.toggle("off", !layer.enabled);
      const grip = term("::", "grip");
      const tog = document.createElement("button");
      tog.className = "tog t";
      setTerm(tog, layer.enabled ? "[x]" : "[ ]");
      tog.addEventListener("click", (e) => {
        e.stopPropagation();
        layer.enabled = !layer.enabled;
        this.changed(false);
      });
      // "+" runs with the previous layer, "->" after it.
      const when = i === 0 ? "" : layer.start === "after_previous" ? "-> " : "+ ";
      const name = term(`${layer.id === this.selected ? "> " : ""}${when}${fx?.name ?? layer.fx}`, "lname");
      const del = document.createElement("button");
      del.className = "del t";
      del.textContent = "x";
      del.title = "delete layer";
      del.addEventListener("click", (e) => {
        e.stopPropagation();
        const at = this.draft.layers.indexOf(layer);
        this.draft.layers.splice(at, 1);
        if (this.selected === layer.id) this.selected = this.draft.layers[Math.min(at, this.draft.layers.length - 1)]?.id ?? null;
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
    });
    this.renderChart();
  }

  /** When each layer runs, as ASCII bars over the preset's length. */
  private renderChart() {
    this.chart.innerHTML = "";
    const { spans, total } = timeline(this.draft);
    if (!spans.length) {
      this.chart.append(term("// nothing runs: a quick fade plays instead", "", "div"));
      return;
    }
    for (const s of spans) {
      const fx = findFx(s.layer.fx);
      const a = total ? Math.round((s.start / total) * BAR_CELLS) : 0;
      const b = total ? Math.max(a + 1, Math.round((s.end / total) * BAR_CELLS)) : 1;
      const bar = ".".repeat(a) + "#".repeat(Math.min(BAR_CELLS, b) - a) + ".".repeat(Math.max(0, BAR_CELLS - b));
      const line = document.createElement("div");
      line.className = "t-line";
      line.classList.toggle("sel", s.layer.id === this.selected);
      line.append(term((fx?.name ?? s.layer.fx).slice(0, 14), "t-name"), term(`[${bar}]`));
      this.chart.append(line);
    }
    this.chart.append(term(`// total ${seconds(total)} | exit plays it backwards`, "t-total", "div"));
  }

  private startReorder(e: MouseEvent, layer: TransitionLayer, row: HTMLElement) {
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
      const target = to > from ? to - 1 : to;
      if (target !== from) {
        this.draft.layers.splice(from, 1);
        this.draft.layers.splice(target, 0, layer);
        this.changed(true);
      } else this.renderList();
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  }

  // ---------- right: the selected layer ----------
  private buildRight() {
    this.right.innerHTML = "";
    const layer = this.draft.layers.find((l) => l.id === this.selected);
    const fx = layer ? findFx(layer.fx) : undefined;
    const index = layer ? this.draft.layers.indexOf(layer) : -1;
    const head = document.createElement("div");
    head.className = "head";
    head.append(term(`// ${fx?.name ?? "layer"}`), term(layer ? `[${index + 1}/${this.draft.layers.length}]` : "[-]"));
    const scroll = document.createElement("div");
    scroll.className = "scroll";
    const foot = document.createElement("div");
    foot.className = "foot";
    foot.append(term("// exit -> entrance"), cmd("./preview", () => this.host.preview(structuredClone(this.draft))));
    this.right.append(head, scroll, foot);
    if (!layer || !fx) {
      scroll.append(term("// pick a layer on the left, or add one", "empty-note", "div"));
      return;
    }

    scroll.append(term("// timing", "section", "div"));
    if (index === 0) scroll.append(term("start: at_0 (first layer)", "t-note", "div"));
    else
      scroll.append(
        chipsControl("start", STARTS, layer.start, (v) => {
          layer.start = v as TransitionLayer["start"];
          this.renderList();
        }),
      );
    if (fx.instant) scroll.append(term("// instant: no duration or easing", "t-note", "div"));
    else
      scroll.append(
        rangeControl("duration", { min: 0, max: MAX_MS, step: 50, unit: "ms" }, layer.duration, (v) => {
          layer.duration = v;
          this.renderChart();
        }),
        chipsControl("easing", EASINGS, layer.easing, (v) => (layer.easing = v as TransitionLayer["easing"])),
      );

    if (fx.params.length) {
      scroll.append(term("// settings", "section", "div"));
      const params = fxParams(fx, layer.params);
      layer.params = params;
      for (const p of fx.params) {
        if (p.when && !p.when(params)) continue;
        scroll.append(paramControl(p, params[p.key], (v) => (params[p.key] = v)));
      }
    }
    this.buildAnimate(scroll, layer);
  }

  /** The wallpaper effect settings this layer moves (from a value to the wallpaper's own). */
  private buildAnimate(scroll: HTMLElement, layer: TransitionLayer) {
    const label = document.createElement("div");
    label.className = "section row";
    label.style.cssText = "display:flex;justify-content:space-between";
    label.append(term("// animate_effect"), term("[from -> own]"));
    scroll.append(label);
    const anims = (layer.animate ??= []);
    if (!anims.length) scroll.append(term("// moves the wallpaper's own effect settings", "t-note", "div"));
    for (const a of anims) {
      const def = findEffect(a.effect)?.params.find((p) => p.key === a.key);
      const box = document.createElement("div");
      box.className = "anim";
      const top = document.createElement("div");
      top.className = "row";
      top.append(
        term(`${a.effect}.${a.key}`),
        cmd("x", () => {
          anims.splice(anims.indexOf(a), 1);
          this.rebuildRight();
        }),
      );
      box.append(top);
      if (def) box.append(paramControl({ ...def, key: "from", when: undefined } as ParamDef, a.from, (v) => (a.from = v)));
      scroll.append(box);
    }
    const add = cmd("+ animate_setting", () => this.pickEffect(add, layer));
    add.style.marginTop = "8px";
    scroll.append(add);
  }

  /** "+ animate_setting": pick an effect, then one of its settings. */
  private pickEffect(after: HTMLElement, layer: TransitionLayer) {
    if (this.addList) {
      this.addList.remove();
      this.addList = null;
      return;
    }
    const box = document.createElement("div");
    box.className = "add-list";
    const effects = () => {
      box.innerHTML = "";
      for (const def of EFFECTS) box.append(cmd(`${def.name} ->`, () => settings(def.id)));
    };
    const settings = (effect: string) => {
      box.innerHTML = "";
      box.append(cmd("<- back", () => effects()));
      for (const p of findEffect(effect)?.params ?? []) {
        if (p.type === "text") continue; // nothing to move between
        box.append(
          cmd(`+ ${p.key}`, () => {
            (layer.animate ??= []).push({ effect, key: p.key, from: p.default });
            this.addList = null;
            this.rebuildRight();
          }),
        );
      }
    };
    effects();
    after.after(box);
    this.addList = box;
  }

  private rebuildRight() {
    const top = this.right.querySelector(".scroll")?.scrollTop ?? 0;
    this.addList = null;
    this.buildRight();
    const s = this.right.querySelector(".scroll");
    if (s) s.scrollTop = top;
  }

  private changed(rebuildRight: boolean) {
    this.renderList();
    if (rebuildRight) this.buildRight();
  }

  private save() {
    if (this.closed) return;
    // Empty animate lists aren't worth saving.
    for (const l of this.draft.layers) if (l.animate && !l.animate.length) delete l.animate;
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
    window.removeEventListener("keydown", this.onKey);
    this.left.remove();
    this.right.remove();
  }
}
