// The control pill: bottom centre of each monitor, hidden until the mouse comes near the
// bottom edge, then it slides up. Commands: ./media ./effects ./modules — the one whose
// panel is open reads "> name".
import { setTerm } from "./term";

export type PillKind = "media" | "effects" | "modules";
const KINDS: PillKind[] = ["media", "effects", "modules"];

/** How close to the bottom edge (CSS px) the mouse must come to reveal the pill. */
const REVEAL = 110;
const HIDE_AFTER = 700;

export class Pill {
  readonly el = document.createElement("nav");
  private buttons = new Map<PillKind, HTMLButtonElement>();
  private active: PillKind | null = null;
  private hideTimer = 0;
  private suppressed = false;

  constructor(
    area: HTMLElement,
    private size: { width: number; height: number; x: number; y: number },
    onPick: (kind: PillKind) => void,
  ) {
    this.el.className = "pill-bar glass pill";
    for (const k of KINDS) {
      const b = document.createElement("button");
      b.className = "cmd t";
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        onPick(k);
      });
      this.buttons.set(k, b);
      this.el.append(b);
    }
    this.render();
    area.append(this.el);
    window.addEventListener("mousemove", (e) => this.onMove(e.clientX, e.clientY));
    window.addEventListener("mouseleave", () => this.scheduleHide());
  }

  private render() {
    for (const [k, b] of this.buttons) {
      setTerm(b, this.active === k ? `> ${k}` : `./${k}`);
      b.classList.toggle("on", this.active === k);
    }
  }

  /** Which panel is open (null = none). While one is open the pill stays up. */
  setActive(kind: PillKind | null) {
    this.active = kind;
    this.render();
    if (kind) this.show();
    else this.scheduleHide();
  }

  /** Hide completely (the mixer covers the screen and has its own controls). */
  setSuppressed(on: boolean) {
    this.suppressed = on;
    if (on) this.el.classList.remove("shown");
  }

  private onMove(x: number, y: number) {
    const s = this.size;
    const inArea = x >= s.x && x < s.x + s.width && y >= s.y && y < s.y + s.height;
    const near = inArea && y >= s.y + s.height - REVEAL;
    const overPill = this.el.matches(":hover");
    if (near || overPill) this.show();
    else if (!this.active) this.scheduleHide();
  }

  private show() {
    if (this.suppressed) return;
    clearTimeout(this.hideTimer);
    this.hideTimer = 0;
    this.el.classList.add("shown");
  }

  private scheduleHide() {
    if (this.active || this.hideTimer) return;
    this.hideTimer = window.setTimeout(() => {
      this.hideTimer = 0;
      if (!this.active) this.el.classList.remove("shown");
    }, HIDE_AFTER);
  }
}
