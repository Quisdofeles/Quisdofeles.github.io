// Date tile: // thursday, a big 17, DEC.
import { setTerm, term } from "../../ui/term";
import { el, everyTick, setText } from "../dom";
import type { ModuleDef } from "../types";

const date: ModuleDef = {
  id: "date",
  name: "date_tile",
  order: 20,
  w: 7,
  h: 7,
  card: true,
  mount(host) {
    host.classList.add("mod-date");
    const day = term("");
    const big = el("div", "display big");
    const month = el("div", "display month");
    host.append(day, big, month);
    const stop = everyTick(() => {
      const d = new Date();
      setTerm(day, `// ${d.toLocaleDateString("en-US", { weekday: "long" }).toLowerCase()}`);
      setText(big, String(d.getDate()));
      setText(month, d.toLocaleDateString("en-US", { month: "short" }).toUpperCase());
    });
    return { dispose: stop };
  },
};
export default date;
