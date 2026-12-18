// Focus timer (pomodoro): pick a length, start, pause, reset. Click-only.
//   > focus_timer                          [running]
//   18:42
//   ━━━━━━━━━━━━━━━━━━──────────
//   1 5 10 15 [30]                 ./pause  ./reset
// When it reaches zero the card pulses until reset or started again.
import { setTerm, term, cmd } from "../../ui/term";
import { Bar, clock, el, setText } from "../dom";
import type { ModuleDef } from "../types";

const LENGTHS = [1, 5, 10, 15, 30];

const focus: ModuleDef = {
  id: "focus",
  name: "focus_timer",
  order: 80,
  w: 14,
  h: 8,
  card: true,
  mount(host) {
    host.classList.add("mod-focus");
    const state = term("[idle]");
    const head = el("div", "row");
    head.append(term("> focus_timer"), state);
    const big = el("span", "display big");
    const hero = el("div", "hero");
    hero.append(big);
    const bar = new Bar();
    const chips = el("div", "chips");
    const actions = el("div", "chips");
    const foot = el("div", "row foot");
    foot.append(chips, actions);
    host.append(head, hero, bar.el, foot);

    let minutes = 30;
    let left = minutes * 60; // seconds left when not running
    let endsAt = 0; // ms timestamp while running
    let timer = 0;

    const remaining = () => (endsAt ? Math.max(0, (endsAt - Date.now()) / 1000) : left);
    const stopTick = () => {
      clearInterval(timer);
      timer = 0;
    };
    const keep = (b: HTMLButtonElement) => {
      b.addEventListener("mousedown", (e) => e.stopPropagation()); // a press, not a drag
      return b;
    };

    function render() {
      const r = remaining();
      const done = r <= 0;
      setText(big, clock(Math.ceil(r)));
      bar.set(1 - r / (minutes * 60));
      setTerm(state, done ? "[done]" : endsAt ? "[running]" : left < minutes * 60 ? "[paused]" : "[idle]");
      host.classList.toggle("done", done);
      if (done && endsAt) {
        endsAt = 0;
        left = 0;
        stopTick();
        renderButtons();
      }
    }

    function renderButtons() {
      chips.replaceChildren(
        ...LENGTHS.map((m) =>
          keep(
            cmd(m === minutes ? `[${m}]` : String(m), () => {
              minutes = m;
              left = m * 60;
              endsAt = 0;
              stopTick();
              renderButtons();
              render();
            }, m === minutes ? "on" : ""),
          ),
        ),
      );
      const running = endsAt > 0;
      const go = keep(
        cmd(running ? "./pause" : "./start", () => {
          if (endsAt) {
            left = remaining();
            endsAt = 0;
            stopTick();
          } else {
            if (left <= 0) left = minutes * 60;
            endsAt = Date.now() + left * 1000;
            timer = window.setInterval(render, 250);
          }
          renderButtons();
          render();
        }),
      );
      const reset = keep(
        cmd("./reset", () => {
          left = minutes * 60;
          endsAt = 0;
          stopTick();
          renderButtons();
          render();
        }),
      );
      actions.replaceChildren(go, reset);
    }

    renderButtons();
    render();
    return { dispose: stopTick };
  },
};
export default focus;
