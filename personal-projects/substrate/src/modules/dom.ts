// Small DOM helpers shared by modules.
export const el = (tag: string, cls?: string, text?: string) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};

export const setText = (e: HTMLElement, text: string) => {
  if (e.textContent !== text) e.textContent = text;
};

/** Run `fn` now and then at the start of every minute (or second). Returns a stop function. */
export function everyTick(fn: () => void, unit: "minute" | "second" = "minute"): () => void {
  let timer = 0;
  const ms = unit === "minute" ? 60_000 : 1000;
  const tick = () => {
    fn();
    timer = window.setTimeout(tick, ms - (Date.now() % ms) + 15);
  };
  tick();
  return () => clearTimeout(timer);
}

/** "shiremanstown" → "@shiremanstown_" (lowercase, spaces become _). */
export const handle = (city: string) => `@${city.trim().toLowerCase().replace(/\s+/g, "_") || "somewhere"}_`;

/** Seconds → "3d_04h_12m" / "4h_12m" / "12m" (uptime and the like). */
export function duration(secs: number): string {
  const d = Math.floor(secs / 86400);
  const h = Math.floor((secs % 86400) / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const p = (n: number) => String(n).padStart(2, "0");
  if (d > 0) return `${d}d_${p(h)}h_${p(m)}m`;
  if (h > 0) return `${h}h_${p(m)}m`;
  return `${m}m`;
}

/** m:ss (or h:mm:ss) for media and timers. */
export function clock(secs: number): string {
  const s = Math.max(0, Math.floor(secs));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/** Block cells: 90% of the text size, 0.22em apart (see .bar in styles.css). */
const BLOCK_SIZE = 0.9;
const BLOCK_GAP = 0.22;

/** Width of one block character (█▓▒░) at a font size: they come from Consolas (Share Tech
 *  Mono has none), whose cells are as wide as Share Tech Mono's. */
const blockWidths = new Map<number, number>();
function blockWidth(px: number): number {
  let w = blockWidths.get(px);
  if (!w) {
    const c = document.createElement("canvas").getContext("2d")!;
    c.font = `${px}px Consolas, "Cascadia Mono", monospace`;
    w = c.measureText("█".repeat(10)).width / 10;
    blockWidths.set(px, w);
  }
  return w;
}

/**
 * Every progress bar in the app: ASCII in shaded blocks, [█ █ █ █ ▓ ░ ░ ░]: full blocks for the
 * fill, light shade for the rest, the cell where the fill ends shaded by how far into it the
 * value reaches (▓ ▒). Cells sit a little apart (letter-spacing) so each block reads as a
 * character, not a smooth line. Fills the width it's given.
 */
export class Bar {
  readonly el = el("div", "bar t");
  private parts: HTMLElement[];
  private cells = 0;
  private share = 0;
  constructor() {
    this.parts = [["sym", "["], ["bar-on", ""], ["bar-edge", ""], ["bar-off", ""], ["sym", "]"]].map(([cls, text]) => {
      const s = el("span", cls, text);
      this.el.append(s);
      return s;
    });
    new ResizeObserver(() => this.fit()).observe(this.el);
  }
  set(share: number | undefined) {
    const s = share === undefined || !Number.isFinite(share) ? 0 : Math.max(0, Math.min(1, share));
    if (s === this.share) return;
    this.share = s;
    this.draw();
  }
  private fit() {
    const w = this.el.clientWidth;
    if (!w) return;
    const px = parseFloat(getComputedStyle(this.el).fontSize);
    const brackets = this.parts[0].offsetWidth + this.parts[4].offsetWidth;
    const size = px * BLOCK_SIZE;
    const cell = blockWidth(size) + size * BLOCK_GAP;
    const n = Math.max(4, Math.floor((w - brackets - 1) / cell));
    if (n === this.cells) return;
    this.cells = n;
    this.draw();
  }
  private draw() {
    const n = this.cells;
    if (!n) return;
    const exact = this.share * n;
    const full = Math.min(n, Math.floor(exact));
    const part = exact - full;
    const edge = full < n ? (part >= 2 / 3 ? "▓" : part >= 1 / 3 ? "▒" : "") : "";
    this.parts[1].textContent = "█".repeat(full);
    this.parts[2].textContent = edge;
    this.parts[3].textContent = "░".repeat(n - full - edge.length);
  }
}

const SVG = "http://www.w3.org/2000/svg";

/** A small live graph of the last `size` values (filled area + line), grayscale. */
export class Spark {
  readonly el = document.createElementNS(SVG, "svg");
  private area = document.createElementNS(SVG, "path");
  private line = document.createElementNS(SVG, "path");
  private values: number[] = [];
  /** max: fixed top of the scale (e.g. 100 for %); omit to follow the largest value shown. */
  constructor(private size = 60, private max?: number, private floor = 1) {
    this.el.setAttribute("class", "spark");
    this.el.setAttribute("viewBox", `0 0 ${size - 1} 100`);
    this.el.setAttribute("preserveAspectRatio", "none");
    this.area.setAttribute("class", "spark-area");
    this.line.setAttribute("class", "spark-line");
    this.el.append(this.area, this.line);
  }
  push(v: number | undefined) {
    this.values.push(v !== undefined && Number.isFinite(v) ? Math.max(0, v) : 0);
    if (this.values.length > this.size) this.values.shift();
    const top = this.max ?? Math.max(this.floor, ...this.values) * 1.15;
    const off = this.size - this.values.length;
    const pts = this.values.map((val, i) => `${i + off},${(100 - (Math.min(val, top) / top) * 96).toFixed(1)}`);
    if (!pts.length) return;
    this.line.setAttribute("d", `M${pts.join(" L")}`);
    this.area.setAttribute("d", `M${off},100 L${pts.join(" L")} L${this.size - 1},100 Z`);
  }
}

/** Fill in a weather value: 31.6 → "32°", missing → "--°". */
export const deg = (n: number | null | undefined) => (n === null || n === undefined || Number.isNaN(n) ? "--°" : `${Math.round(n)}°`);

/** Local hour 0–23 → "12a", "3p". */
export const hour12 = (h: number) => `${h % 12 || 12}${h < 12 ? "a" : "p"}`;
