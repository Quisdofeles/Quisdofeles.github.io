// Date and time:
//   > local_time                                   utc-05:00
//   10:32 [pm]                                  // thursday
//         :47                                       DEC 17
//   ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━  (the day so far)
//   day_351/365  |  wk_51  |  q4                  94% of day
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

function utcOffset(d: Date): string {
  const off = -d.getTimezoneOffset();
  const a = Math.abs(off);
  return `utc${off < 0 ? "-" : "+"}${String(Math.floor(a / 60)).padStart(2, "0")}:${String(a % 60).padStart(2, "0")}`;
}

const datetime: ModuleDef = {
  id: "datetime",
  name: "date_time",
  order: 20,
  w: 22,
  h: 8,
  card: true,
  mount(host) {
    host.classList.add("mod-datetime");
    const zone = term("");
    const head = el("div", "row");
    head.append(term("> local_time"), zone);

    const time = el("span", "display big");
    const ampm = term("");
    const secs = term("");
    const stack = el("div", "stack");
    stack.append(ampm, secs);
    const left = el("div", "val");
    left.append(time, stack);
    const day = term("");
    const date = el("div", "display side-big");
    const right = el("div", "side");
    right.append(day, date);
    const hero = el("div", "hero");
    hero.append(left, right);

    const bar = new Bar();
    const facts = term("");
    const share = term("");
    const foot = el("div", "row foot");
    foot.append(facts, share);
    host.append(head, hero, bar.el, foot);

    const stop = everyTick(() => {
      const d = new Date();
      const h = d.getHours();
      setText(time, `${h % 12 || 12}:${String(d.getMinutes()).padStart(2, "0")}`);
      setTerm(ampm, h < 12 ? "[am]" : "[pm]");
      setTerm(secs, `:${String(d.getSeconds()).padStart(2, "0")}`);
      setTerm(day, `// ${d.toLocaleDateString("en-US", { weekday: "long" }).toLowerCase()}`);
      setText(date, `${d.toLocaleDateString("en-US", { month: "short" }).toUpperCase()} ${d.getDate()}`);
      setTerm(zone, utcOffset(d));
      const start = new Date(d.getFullYear(), 0, 1);
      const yearDays = new Date(d.getFullYear(), 1, 29).getMonth() === 1 ? 366 : 365;
      const dayOfYear = Math.floor((d.getTime() - start.getTime()) / 86400000) + 1;
      setTerm(facts, `day_${dayOfYear}/${yearDays} | wk_${isoWeek(d)} | q${Math.floor(d.getMonth() / 3) + 1}`);
      const dayShare = (h * 3600 + d.getMinutes() * 60 + d.getSeconds()) / 86400;
      bar.set(dayShare);
      setTerm(share, `${Math.floor(dayShare * 100)}% of day`);
    }, "second");
    return { dispose: stop };
  },
};
export default datetime;
