// Date and time in one card:
//   > local_time                 // thursday
//   10:25 [pm]                       DEC 17
import { setTerm, term } from "../../ui/term";
import { el, everyTick, setText } from "../dom";
import type { ModuleDef } from "../types";

const datetime: ModuleDef = {
  id: "datetime",
  name: "date_time",
  order: 20,
  w: 22,
  h: 7,
  card: true,
  mount(host) {
    host.classList.add("mod-pair", "mod-datetime");
    const day = term("");
    const top = el("div", "row");
    top.append(term("> local_time"), day);

    const time = el("span", "display big");
    const ampm = term("", "unit");
    const left = el("div", "val");
    left.append(time, ampm);
    const date = el("div", "display side-big");
    const bottom = el("div", "bottom");
    bottom.append(left, date);
    host.append(top, bottom);

    const stop = everyTick(() => {
      const d = new Date();
      const h = d.getHours();
      setText(time, `${h % 12 || 12}:${String(d.getMinutes()).padStart(2, "0")}`);
      setTerm(ampm, h < 12 ? "[am]" : "[pm]");
      setTerm(day, `// ${d.toLocaleDateString("en-US", { weekday: "long" }).toLowerCase()}`);
      setText(date, `${d.toLocaleDateString("en-US", { month: "short" }).toUpperCase()} ${d.getDate()}`);
    });
    return { dispose: stop };
  },
};
export default datetime;
