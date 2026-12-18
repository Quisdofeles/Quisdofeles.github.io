// Clock: > local_time [pm], a big 7:36, @city_ (from the weather location).
import { setTerm, term } from "../../ui/term";
import { el, everyTick, handle, setText } from "../dom";
import type { ModuleDef } from "../types";

const clock: ModuleDef = {
  id: "clock",
  name: "clock",
  order: 30,
  w: 13,
  h: 7,
  card: true,
  needs: { weather: true },
  mount(host) {
    host.classList.add("mod-clock");
    const ampm = term("");
    const top = el("div", "row");
    top.append(term("> local_time"), ampm);
    const big = el("div", "display big");
    const city = term(handle(""), "city");
    host.append(top, big, city);
    const stop = everyTick(() => {
      const d = new Date();
      const h = d.getHours();
      setText(big, `${h % 12 || 12}:${String(d.getMinutes()).padStart(2, "0")}`);
      setTerm(ampm, h < 12 ? "[am]" : "[pm]");
    });
    return {
      weather: (w) => setTerm(city, handle(w.city)),
      dispose: stop,
    };
  },
};
export default clock;
