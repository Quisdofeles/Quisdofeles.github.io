// Mixer controls, built from an effect's ParamDefs. All grayscale, all terminal text.
//   range  → label, value, thin slider          select → [chosen] other other
//   toggle → [x] name / [ ] name                color  → swatch + hex
//   text   → one-line text field (typing works: the mixer brings the window to the front)
import type { ParamDef, ParamValue } from "../render/effects/types";
import { MOTION_SHAPES, SPEEDS, defaultMotion, type Motion, type MotionShape } from "../render/effects/motion";
import { cmd, setTerm, term } from "./term";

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
  private band = Object.assign(document.createElement("span"), { className: "band" });
  private dragging = false;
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
    this.band.hidden = true;
    this.el.append(this.band, Object.assign(document.createElement("span"), { className: "thumb" }));
    this.el.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      e.stopPropagation(); // a slider press is never a module drag or a click-outside
      e.preventDefault();
      this.dragging = true;
      this.el.style.removeProperty("--t");
      this.fromX(e.clientX);
      const move = (m: MouseEvent) => this.fromX(m.clientX);
      const up = () => {
        this.dragging = false;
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
  private pct(v: number) {
    const { min, max } = this.o;
    return `${Math.max(0, Math.min(1, (v - min) / (max - min || 1))) * 100}%`;
  }
  private paint() {
    this.el.style.setProperty("--p", this.pct(this.v));
  }
  /** Motion: the range it moves over, as a faint band (null: none). */
  setBand(range: [number, number] | null) {
    this.band.hidden = !range;
    if (range) {
      this.el.style.setProperty("--b0", this.pct(range[0]));
      this.el.style.setProperty("--b1", this.pct(range[1]));
    }
  }
  /** Motion: the thumb shows the moving value (the fill stays at the centre). null = the value. */
  setLive(v: number | null) {
    if (v === null || this.dragging) this.el.style.removeProperty("--t");
    else this.el.style.setProperty("--t", this.pct(v));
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

/** What a motion-enabled slider needs from the mixer. */
export interface MotionBinding {
  get(): Motion | undefined;
  /** Store it on the layer (saved with the preset). */
  set(m: Motion): void;
  /** The setting's value right now (moved), or null when it isn't moving. */
  live(): number | null;
}

const secs = (s: number) => `${s}s`;

/**
 * A slider with a motion toggle: `cell_size  8px [~]`. On, a small row opens under it:
 *   shape  [smooth] drift pulse step
 *   speed  <- 6s ->
 *   offset <- 0% ->
 *   amount ±1.5px   6.5..9.5px
 *   ━━━━▌━━━━━━━━
 * The slider's value is the centre; its thumb follows the moving value, a faint band shows
 * the range. `tick()` refreshes the live thumb (the mixer calls it every frame or so).
 */
export function motionRangeControl(
  label: string,
  opts: { min: number; max: number; step: number; unit?: string },
  value: number,
  onInput: (v: number) => void,
  motion: MotionBinding,
): { el: HTMLElement; tick(): void } {
  const root = document.createElement("div");
  root.className = "ctl";
  const row = document.createElement("div");
  row.className = "row";
  const val = term("", "val");
  const right = document.createElement("span");
  right.className = "ctl-right";
  const toggle = document.createElement("button");
  toggle.className = "mtog t";
  toggle.title = "motion";
  right.append(val, toggle);
  row.append(term(label), right);
  const unit = opts.unit ?? "";
  let center = value;
  const show = () => setTerm(val, `${fmt(center, opts.step)}${unit}`);
  const slider = new Slider(opts, value, (v) => {
    center = v;
    show();
    onInput(v);
    paintBand();
    renderRow();
  });
  const box = document.createElement("div");
  box.className = "motion";
  root.append(row, slider.el, box);

  const half = (opts.max - opts.min) / 2;
  const amountStep = Math.max(opts.step / 10, 0.0001);
  const range = (m: Motion): [number, number] => [Math.max(opts.min, center - m.amount), Math.min(opts.max, center + m.amount)];
  const paintBand = () => {
    const m = motion.get();
    slider.setBand(m?.on ? range(m) : null);
  };
  const paintToggle = () => {
    const on = !!motion.get()?.on;
    setTerm(toggle, "[~]");
    toggle.classList.toggle("on", on);
  };
  const update = (patch: Partial<Motion>) => {
    const m = { ...(motion.get() ?? defaultMotion(opts)), ...patch };
    motion.set(m);
    paintToggle();
    paintBand();
    renderRow();
  };
  toggle.addEventListener("click", (e) => {
    e.stopPropagation();
    const m = motion.get();
    update({ on: !m?.on });
    if (!motion.get()?.on) slider.setLive(null);
  });

  let amountText: HTMLElement | null = null;
  const amountLabel = (m: Motion) => {
    const [lo, hi] = range(m);
    return `±${fmt(m.amount, amountStep)}${unit}  ${fmt(lo, amountStep)}..${fmt(hi, amountStep)}${unit}`;
  };
  function renderRow() {
    const m = motion.get();
    box.hidden = !m?.on;
    if (!m?.on) {
      box.replaceChildren();
      return;
    }
    if (box.childElementCount) {
      // Only the amount text depends on the centre: keep the rest (and any drag) as it is.
      if (amountText) setTerm(amountText, amountLabel(m));
      return;
    }
    const line = (name: string, ...parts: HTMLElement[]) => {
      const r = document.createElement("div");
      r.className = "mrow";
      r.append(term(name, "mlabel"), ...parts);
      box.append(r);
      return r;
    };
    const shapes = document.createElement("span");
    shapes.className = "chips";
    const shapeButtons = MOTION_SHAPES.map((s) => {
      const b = document.createElement("button");
      b.className = "chip t";
      b.textContent = s;
      b.classList.toggle("on", s === m.shape);
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        for (const x of shapeButtons) x.classList.toggle("on", x === b);
        motion.set({ ...motion.get()!, shape: s as MotionShape });
      });
      return b;
    });
    shapes.append(...shapeButtons);
    line("shape", shapes);

    const speedVal = term(secs(m.speed), "mval");
    const stepSpeed = (d: 1 | -1) => {
      const cur = motion.get()!;
      // From the nearest preset speed, one along.
      let i = 0;
      SPEEDS.forEach((s, j) => Math.abs(s - cur.speed) < Math.abs(SPEEDS[i] - cur.speed) && (i = j));
      const next = SPEEDS[Math.max(0, Math.min(SPEEDS.length - 1, i + d))];
      motion.set({ ...cur, speed: next });
      setTerm(speedVal, secs(next));
    };
    const offVal = term(`${Math.round(m.offset * 100)}%`, "mval");
    const stepOffset = (d: number) => {
      const cur = motion.get()!;
      const next = Math.round(((cur.offset + d + 1) % 1) * 10) / 10;
      motion.set({ ...cur, offset: next });
      setTerm(offVal, `${Math.round(next * 100)}%`);
    };
    line("speed", cmd("<-", () => stepSpeed(-1)), speedVal, cmd("->", () => stepSpeed(1)));
    line("offset", cmd("<-", () => stepOffset(-0.1)), offVal, cmd("->", () => stepOffset(0.1)));

    amountText = term(amountLabel(m), "mval");
    line("amount", amountText);
    const amount = new Slider({ min: 0, max: half, step: amountStep }, m.amount, (a) => {
      motion.set({ ...motion.get()!, amount: a });
      if (amountText) setTerm(amountText, amountLabel(motion.get()!));
      paintBand();
    });
    amount.el.classList.add("small");
    box.append(amount.el);
  }

  show();
  paintToggle();
  paintBand();
  renderRow();
  return {
    el: root,
    tick() {
      slider.setLive(motion.get()?.on ? motion.live() : null);
    },
  };
}
