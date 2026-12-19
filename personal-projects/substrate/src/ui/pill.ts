// The control card: bottom centre of a monitor. A side mouse button (back / forward) on the
// wallpaper opens the media carousel with this card under it (press again to close both). Two labelled rows:
//   // configure  ./effects ./transitions ./modules   (the open panel reads "> name")
//   // display    [fill] fit stretch         (for the current media; hidden without media)
// Labels sit a step dimmer than the commands.
import type { FitMode } from "../bridge";
import { setTerm, term } from "./term";

export type PillKind = "effects" | "transitions" | "modules";
const KINDS: PillKind[] = ["effects", "transitions", "modules"];
const FITS: FitMode[] = ["fill", "fit", "stretch"];

export interface PillHooks {
  pick(kind: PillKind): void;
  /** The current media's fit, or null when there's no media. */
  fit(): FitMode | null;
  setFit(fit: FitMode): void;
}

export class Pill {
  readonly el = document.createElement("nav");
  private buttons = new Map<PillKind, HTMLButtonElement>();
  private fitButtons = new Map<FitMode, HTMLButtonElement>();
  private fitRow: HTMLElement;
  private active: string | null = null;
  private suppressed = false;

  constructor(area: HTMLElement, private hooks: PillHooks) {
    this.el.className = "pill-bar glass pill";
    const openRow = this.row("// configure");
    for (const k of KINDS) {
      const b = this.button(openRow, () => hooks.pick(k));
      this.buttons.set(k, b);
    }
    this.fitRow = this.row("// display");
    for (const f of FITS) {
      const b = this.button(this.fitRow, () => {
        hooks.setFit(f);
        this.render();
      });
      this.fitButtons.set(f, b);
    }
    this.render();
    area.append(this.el);
    // A click anywhere else puts it away (unless a panel it opened is still up).
    window.addEventListener("mousedown", (e) => {
      if (e.button === 3 || e.button === 4 || !this.shown || this.active) return;
      if (!this.el.contains(e.target as Node)) this.hide();
    });
  }

  private row(label: string): HTMLElement {
    const r = document.createElement("div");
    r.className = "prow";
    r.append(term(label, "plabel"));
    this.el.append(r);
    return r;
  }

  private button(row: HTMLElement, onClick: () => void): HTMLButtonElement {
    const b = document.createElement("button");
    b.className = "cmd t";
    b.addEventListener("mousedown", (e) => e.stopPropagation());
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      onClick();
    });
    row.append(b);
    return b;
  }

  /** Refresh both rows (e.g. the media or its fit changed elsewhere). */
  render() {
    for (const [k, b] of this.buttons) {
      setTerm(b, this.active === k ? `> ${k}` : `./${k}`);
      b.classList.toggle("on", this.active === k);
    }
    const fit = this.hooks.fit();
    this.fitRow.hidden = fit === null;
    for (const [f, b] of this.fitButtons) {
      setTerm(b, fit === f ? `[${f}]` : f);
      b.classList.toggle("on", fit === f);
    }
  }

  get shown() {
    return this.el.classList.contains("shown");
  }

  /** Which panel is open (null = none; "media" highlights nothing). While one is open the card stays up. */
  setActive(kind: string | null) {
    this.active = kind;
    this.render();
    if (kind) this.show();
  }

  /** Hide completely (the mixer covers the screen and has its own controls). */
  setSuppressed(on: boolean) {
    this.suppressed = on;
    if (on) this.el.classList.remove("shown");
  }

  show() {
    if (this.suppressed) return;
    this.render();
    this.el.classList.add("shown");
  }

  hide() {
    this.el.classList.remove("shown");
  }
}
