// The pointer on the wallpaper, drawn by Substrate itself.
//
// Behind the desktop icons this window never gets real mouse input. Rust watches the mouse,
// decides whether the cursor is over bare desktop (not a window, not an icon) and sends
// `substrate:pointer` events: move / down / up / wheel / leave, in this window's device px.
// Here they become ordinary DOM mouse events at that spot, and hover is a class: every
// element under the pointer (and its ancestors) gets `.hov`. CSS never uses `:hover`, which
// only follows real input.
//
// Real (trusted) mouse events are ignored unless the window is in front (Ctrl+Alt+Space, the
// effect mixer): then the real mouse drives the same `.hov` and events, and Rust sends nothing.
// So each press reaches the page exactly once, from exactly one source.
import { events } from "../bridge";

const MOUSE = ["mousedown", "mouseup", "click", "auxclick", "dblclick", "mousemove", "mouseover", "mouseout", "contextmenu"] as const;

export class Pointer {
  private front = false;
  /** Elements carrying `.hov`, innermost first. */
  private hovered: Element[] = [];
  /** Where the left/right button went down (a click needs down and up on it). */
  private pressed = new Map<number, Element>();
  private buttons = 0;
  private x = -1;
  private y = -1;

  constructor() {
    for (const type of MOUSE) {
      window.addEventListener(
        type,
        (e) => {
          if (!e.isTrusted) return;
          if (!this.front) {
            // Behind the icons the only real input is stray (Windows handing this window a
            // click it shouldn't): the synthetic copy from Rust is the one that counts.
            e.stopImmediatePropagation();
            if (type !== "mousemove") e.preventDefault();
            return;
          }
          if (type === "mousemove") this.hover((e as MouseEvent).clientX, (e as MouseEvent).clientY);
        },
        { capture: true },
      );
    }
    document.documentElement.addEventListener("mouseleave", (e) => e.isTrusted && this.front && this.clear());
  }

  async listen() {
    // The page can change under a pointer that isn't moving (a panel opens, a card moves).
    window.setInterval(() => this.refresh(), 200);
    await events.onPointer((p) => {
      if (this.front) return;
      const x = p.x / devicePixelRatio;
      const y = p.y / devicePixelRatio;
      switch (p.kind) {
        case "move":
          this.move(x, y);
          break;
        case "down":
          this.down(x, y, p.button);
          break;
        case "up":
          this.up(x, y, p.button);
          break;
        case "wheel":
          this.at(x, y).dispatchEvent(new WheelEvent("wheel", { deltaY: -p.delta, deltaMode: 0, clientX: x, clientY: y, bubbles: true, cancelable: true }));
          break;
        case "leave":
          this.leave();
          break;
      }
    });
  }

  /** In front the real mouse takes over (and the synthetic hover is dropped). */
  setFront(front: boolean) {
    if (front === this.front) return;
    this.front = front;
    this.clear();
    this.pressed.clear();
    this.buttons = 0;
  }

  /** Re-check what's under a pointer that hasn't moved (the page changed under it). */
  refresh() {
    if (this.x >= 0 && !this.front) this.hover(this.x, this.y);
  }

  private at(x: number, y: number): Element {
    return document.elementFromPoint(x, y) ?? document.body;
  }

  private fire(type: string, target: Element, x: number, y: number, button = 0) {
    target.dispatchEvent(
      new MouseEvent(type, { clientX: x, clientY: y, button, buttons: this.buttons, bubbles: true, cancelable: true, view: window }),
    );
  }

  private move(x: number, y: number) {
    this.x = x;
    this.y = y;
    const target = this.hover(x, y);
    this.fire("mousemove", target, x, y);
  }

  private down(x: number, y: number, button: number) {
    this.x = x;
    this.y = y;
    const target = this.hover(x, y);
    this.buttons |= button === 2 ? 2 : 1;
    this.pressed.set(button, target);
    this.fire("mousedown", target, x, y, button);
  }

  private up(x: number, y: number, button: number) {
    const target = this.hover(x, y);
    this.buttons &= ~(button === 2 ? 2 : 1);
    this.fire("mouseup", target, x, y, button);
    const start = this.pressed.get(button);
    this.pressed.delete(button);
    if (button !== 0 || !start) return;
    // Like a browser: the click goes to the nearest element that holds both ends.
    let common: Element | null = start;
    while (common && !common.contains(target)) common = common.parentElement;
    if (common?.isConnected) this.fire("click", common, x, y);
  }

  private leave() {
    this.x = this.y = -1;
    this.clear();
    // A drag never ends by leaving: the release still comes (module edit mode's hook) or
    // the next press resets it.
  }

  /** Mark what's under (x, y) and its ancestors as hovered. */
  private hover(x: number, y: number): Element {
    const target = this.at(x, y);
    const chain: Element[] = [];
    for (let e: Element | null = target; e && e !== document.documentElement; e = e.parentElement) chain.push(e);
    const keep = new Set(chain);
    for (const e of this.hovered) if (!keep.has(e)) e.classList.remove("hov");
    const had = new Set(this.hovered);
    for (const e of chain) if (!had.has(e)) e.classList.add("hov");
    this.hovered = chain;
    return target;
  }

  private clear() {
    for (const e of this.hovered) e.classList.remove("hov");
    this.hovered = [];
  }
}
