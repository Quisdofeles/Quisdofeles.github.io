// Date and time, small and near-square:
//   // friday            wk_51
//   10:32 [pm]
//         :47
//   DEC 17                 94%
//   [████████████████▓░░░░]   (the day so far)
import { setTerm, term } from "../../ui/term";
import { Bar, el, everyTick, setText } from "../dom";
import type { ModuleDef } from "../types";

/** ISO week number (weeks start Monday; week 1 holds the year's first Thursday). */
function isoWeek(d: Date): number {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const start = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  return Math.ceil(((t.getTime() - start.getTime()) / 86400000 + 1) / 7);
}

const datetime: ModuleDef = {
  id: "datetime",
  name: "date_time",
  order: 20,
  w: 10,
  h: 7,
  card: true,
  mount(host) {
    host.classList.add("mod-datetime");
    const day = term("");
    const week = term("");
    const head = el("div", "row");
    head.append(day, week);

    const time = el("span", "display big");
    const ampm = term("");
    const secs = term("");
    const stack = el("div", "stack");
    stack.append(ampm, secs);
    const hero = el("div", "val");
    hero.append(time, stack);

    const date = el("span", "display mid");
    const share = term("", "dim");
    const line = el("div", "row date-line");
    line.append(date, share);
    const bar = new Bar();
    host.append(head, hero, line, bar.el);

    const stop = everyTick(() => {
      const d = new Date();
      const h = d.getHours();
      setText(time, `${h % 12 || 12}:${String(d.getMinutes()).padStart(2, "0")}`);
      setTerm(ampm, h < 12 ? "[am]" : "[pm]");
      setTerm(secs, `:${String(d.getSeconds()).padStart(2, "0")}`);
      setTerm(day, `// ${d.toLocaleDateString("en-US", { weekday: "long" }).toLowerCase()}`);
      setTerm(week, `wk_${isoWeek(d)}`);
      setText(date, `${d.toLocaleDateString("en-US", { month: "short" }).toUpperCase()} ${d.getDate()}`);
      const dayShare = (h * 3600 + d.getMinutes() * 60 + d.getSeconds()) / 86400;
      bar.set(dayShare);
      setTerm(share, `${Math.floor(dayShare * 100)}%`);
    }, "second");
    return { dispose: stop };
  },
};
export default datetime;
