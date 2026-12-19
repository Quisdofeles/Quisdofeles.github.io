// Mixer controls, built from an effect's ParamDefs. All grayscale, all terminal text.
//   range  → label, value, thin slider          select → [chosen] other other
//   toggle → [x] name / [ ] name                color  → swatch + hex
//   text   → one-line text field (typing works: the mixer brings the window to the front)
import type { ParamDef, ParamValue } from "../render/effects/types";
import { setTerm, term } from "./term";

const fmt = (v: number, step: number) => {
  const decimals = step >= 1 ? 0 : step >= 0.1 ? 1 : step >= 0.01 ? 2 : 3;
  return v.toFixed(decimals);
};

/**
 * A slider: thin track, white fill, 4px thumb. Not an <input type=range>: those only follow
 * real mouse input, and behind the icons the page only gets Substrate's own pointer events
 * (ui/pointer.ts). This one drags from plain mousedown / mousemove / mouseup, from either.
 */
export class Slider {
  readonly el = document.createElement("div");
  private v: number;
  constructor(
    private o: { min: number; max: number; step: number },
    value: number,
    /** While dragging (live). */
    private onInput: (v: number) => void,
    /** When let go. */
    private onChange?: (v: number) => void,
  ) {
    this.v = value;
    this.el.className = "range slider";
    this.el.append(Object.assign(document.createElement("span"), { className: "thumb" }));
    this.el.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      e.stopPropagation(); // a slider press is never a module drag or a click-outside
      e.preventDefault();
      this.fromX(e.clientX);
      const move = (m: MouseEvent) => this.fromX(m.clientX);
      const up = () => {
        window.removeEventListener("mousemove", move, true);
        window.removeEventListener("mouseup", up, true);
        this.onChange?.(this.v);
      };
      window.addEventListener("mousemove", move, true);
      window.addEventListener("mouseup", up, true);
    });
    this.paint();
  }
  get value() {
    return this.v;
  }
  set value(v: number) {
    this.v = v;
    this.paint();
  }
  private fromX(x: number) {
    const r = this.el.getBoundingClientRect();
    const t = Math.max(0, Math.min(1, (x - r.left) / (r.width || 1)));
    const { min, max, step } = this.o;
    const v = Math.min(max, Math.max(min, Math.round((min + t * (max - min)) / step) * step + 0));
    const clean = Number(v.toFixed(6));
    if (clean === this.v) return;
    this.v = clean;
    this.paint();
    this.onInput(clean);
  }
  private paint() {
    const { min, max } = this.o;
    this.el.style.setProperty("--p", `${((this.v - min) / (max - min || 1)) * 100}%`);
  }
}

export function rangeControl(
  label: string,
  opts: { min: number; max: number; step: number; unit?: string },
  value: number,
  onInput: (v: number) => void,
): HTMLElement {
  const root = document.createElement("div");
  root.className = "ctl";
  const row = document.createElement("div");
  row.className = "row";
  const val = term("", "val");
  row.append(term(label), val);
  const show = (v: number) => setTerm(val, `${fmt(v, opts.step)}${opts.unit ?? ""}`);
  const slider = new Slider(opts, value, (v) => {
    show(v);
    onInput(v);
  });
  show(value);
  root.append(row, slider.el);
  return root;
}

export function chipsControl(label: string, options: readonly string[], value: string, onPick: (v: string) => void): HTMLElement {
  const root = document.createElement("div");
  root.className = "ctl";
  const chips = document.createElement("div");
  chips.className = "chips";
  const buttons = options.map((o) => {
    const b = document.createElement("button");
    b.className = "chip t";
    b.textContent = o;
    b.classList.toggle("on", o === value);
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      for (const x of buttons) x.classList.toggle("on", x === b);
      onPick(o);
    });
    return b;
  });
  chips.append(...buttons);
  root.append(term(label), chips);
  return root;
}

export function toggleControl(label: string, value: boolean, onToggle: (v: boolean) => void): HTMLElement {
  const b = document.createElement("button");
  b.className = "toggle t";
  let on = value;
  const render = () => {
    b.innerHTML = "";
    b.append(term(on ? "[x]" : "[ ]", on ? "hi" : ""), term(label, "word"));
  };
  b.addEventListener("click", (e) => {
    e.stopPropagation();
    on = !on;
    render();
    onToggle(on);
  });
  render();
  return b;
}

export function colorControl(label: string, value: string, onInput: (v: string) => void): HTMLElement {
  const root = document.createElement("div");
  root.className = "ctl";
  const field = document.createElement("label");
  field.className = "color-field";
  const swatch = document.createElement("input");
  swatch.type = "color";
  swatch.value = value;
  const hex = document.createElement("input");
  hex.type = "text";
  hex.value = value;
  hex.spellcheck = false;
  hex.maxLength = 7;
  swatch.addEventListener("input", () => {
    hex.value = swatch.value;
    onInput(swatch.value);
  });
  hex.addEventListener("input", () => {
    const v = hex.value.trim();
    if (/^#?[0-9a-f]{6}$/i.test(v)) {
      const c = v.startsWith("#") ? v : `#${v}`;
      swatch.value = c.toLowerCase();
      onInput(c.toLowerCase());
    }
  });
  field.append(swatch, hex);
  root.append(term(label), field);
  return root;
}

export function textControl(label: string, value: string, onInput: (v: string) => void): HTMLElement {
  const root = document.createElement("div");
  root.className = "ctl";
  const field = document.createElement("label");
  field.className = "text-field";
  const input = document.createElement("input");
  input.type = "text";
  input.value = value;
  input.spellcheck = false;
  input.addEventListener("input", () => onInput(input.value));
  field.append(term(">"), input);
  root.append(term(label), field);
  return root;
}

/** The right control for one effect setting. */
export function paramControl(def: ParamDef, value: ParamValue, onChange: (v: ParamValue) => void): HTMLElement {
  switch (def.type) {
    case "range":
      return rangeControl(def.key, def, Number(value), onChange);
    case "select":
      return chipsControl(def.key, def.options, String(value), onChange);
    case "toggle":
      return toggleControl(def.key, !!value, onChange);
    case "color":
      return colorControl(def.key, String(value), onChange);
    case "text":
      return textControl(def.key, String(value), onChange);
  }
}
