// The control card: bottom centre of a monitor. A side mouse button (back / forward) on the
// wallpaper opens the media carousel with this card under it (press again to close both):
//   // configure  ./effects ./transitions ./modules   (the open panel reads "> name")
// The label sits a step dimmer than the commands. Fit moved to each wallpaper's ./settings (v0.10).
import { setTerm, term } from "./term";

export type PillKind = "effects" | "transitions" | "modules";
const KINDS: PillKind[] = ["effects", "transitions", "modules"];

export interface PillHooks {
  pick(kind: PillKind): void;
}

export class Pill {
  readonly el = document.createElement("nav");
  private buttons = new Map<PillKind, HTMLButtonElement>();
  private active: string | null = null;
  private suppressed = false;

  constructor(area: HTMLElement, hooks: PillHooks) {
    this.el.className = "pill-bar glass pill";
    const openRow = this.row("// configure");
    for (const k of KINDS) {
      const b = this.button(openRow, () => hooks.pick(k));
      this.buttons.set(k, b);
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

  /** Refresh the buttons. */
  render() {
    for (const [k, b] of this.buttons) {
      setTerm(b, this.active === k ? `> ${k}` : `./${k}`);
      b.classList.toggle("on", this.active === k);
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
