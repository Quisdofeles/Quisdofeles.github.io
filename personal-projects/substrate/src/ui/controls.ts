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
  const input = document.createElement("input");
  input.type = "range";
  input.className = "range";
  input.min = String(opts.min);
  input.max = String(opts.max);
  input.step = String(opts.step);
  input.value = String(value);
  const sync = () => {
    const v = Number(input.value);
    const p = ((v - opts.min) / (opts.max - opts.min || 1)) * 100;
    input.style.setProperty("--p", `${p}%`);
    setTerm(val, `${fmt(v, opts.step)}${opts.unit ?? ""}`);
  };
  input.addEventListener("input", () => {
    sync();
    onInput(Number(input.value));
  });

  input.addEventListener("mousedown", (e) => e.stopPropagation());
  sync();
  root.append(row, input);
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
