// Calendar: this month as six weeks, today inverted, beside the big month name (two columns
// keep it to the one module height). Holidays have a dot under the day; the user's own dates
// (birthday...: settings → ui.dates, never in the code) a ring around it. The left column ends
// with the next one.
//   DEC              su mo tu we th fr sa
//   2026 [wk_51]           1  2  3  4  5
//                     6  7  8  9 10 11 12
//                    ...  [17] ...
//   // christmas_eve   ...      24 25 ...
//   in_7d             ...
import { setTerm, term } from "../../ui/term";
import { el, everyTick, setText } from "../dom";
import type { ModuleDef } from "../types";

const DAYS = ["su", "mo", "tu", "we", "th", "fr", "sa"];
const DAY_MS = 86_400_000;

const key = (m: number, d: number) => `${String(m + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;

/** The nth weekday (0 = sunday) of a month; n = -1 for the last one. Returns the day of month. */
function nthWeekday(y: number, m: number, dow: number, n: number): number {
  if (n > 0) return 1 + ((dow - new Date(y, m, 1).getDay() + 7) % 7) + (n - 1) * 7;
  const last = new Date(y, m + 1, 0);
  return last.getDate() - ((last.getDay() - dow + 7) % 7);
}

/** Easter sunday (Gregorian, anonymous algorithm): [month, day]. */
function easter(y: number): [number, number] {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const n = h + l - 7 * m + 114;
  return [Math.floor(n / 31) - 1, (n % 31) + 1];
}

/** Major US holidays of a year, "MM-DD" → name. */
const holidayCache = new Map<number, Map<string, string>>();
function holidays(y: number): Map<string, string> {
  let h = holidayCache.get(y);
  if (h) return h;
  const [em, ed] = easter(y);
  h = new Map([
    [key(0, 1), "new_years_day"],
    [key(0, nthWeekday(y, 0, 1, 3)), "mlk_day"],
    [key(1, 14), "valentines_day"],
    [key(1, nthWeekday(y, 1, 1, 3)), "presidents_day"],
    [key(2, 17), "st_patricks_day"],
    [key(em, ed), "easter"],
    [key(4, nthWeekday(y, 4, 0, 2)), "mothers_day"],
    [key(4, nthWeekday(y, 4, 1, -1)), "memorial_day"],
    [key(5, nthWeekday(y, 5, 0, 3)), "fathers_day"],
    [key(5, 19), "juneteenth"],
    [key(6, 4), "independence_day"],
    [key(8, nthWeekday(y, 8, 1, 1)), "labor_day"],
    [key(9, 31), "halloween"],
    [key(10, 11), "veterans_day"],
    [key(10, nthWeekday(y, 10, 4, 4)), "thanksgiving"],
    [key(11, 24), "christmas_eve"],
    [key(11, 25), "christmas"],
    [key(11, 31), "new_years_eve"],
  ]);
  holidayCache.set(y, h);
  return h;
}

const calendar: ModuleDef = {
  id: "calendar",
  name: "calendar",
  order: 60,
  w: 16,
  h: 8,
  card: true,
  mount(host) {
    host.classList.add("mod-calendar");
    const month = el("span", "display month");
    const year = term("");
    const week = term("");
    const sub = el("div", "row cal-sub");
    sub.append(year, week);
    const next = term("", "next", "div");
    const when = term("", "when", "div");
    const side = el("div", "cal-side");
    side.append(month, sub, next, when);

    const grid = el("div", "cal-grid");
    for (const d of DAYS) grid.append(term(d, "dow"));
    const cells = Array.from({ length: 42 }, () => {
      const c = el("span", "day t");
      grid.append(c);
      return c;
    });
    host.append(side, grid);

    let mine: Record<string, string> = {};
    /** What's on a date: the user's own date first, then a holiday. */
    const eventOn = (d: Date) => {
      const k = key(d.getMonth(), d.getDate());
      return mine[k] ? { name: mine[k], own: true } : holidays(d.getFullYear()).has(k) ? { name: holidays(d.getFullYear()).get(k)!, own: false } : null;
    };

    let shown = "";
    const render = () => {
      const now = new Date();
      const today = now.toDateString();
      if (today === shown) return;
      shown = today;
      const y = now.getFullYear();
      const m = now.getMonth();
      setText(month, now.toLocaleDateString("en-US", { month: "short" }).toUpperCase());
      setTerm(year, String(y));
      const first = new Date(y, m, 1).getDay();
      const count = new Date(y, m + 1, 0).getDate();
      // Always six weeks (the card never changes height); the neighbouring months' days are faint.
      const prevCount = new Date(y, m, 0).getDate();
      cells.forEach((c, i) => {
        const day = i - first + 1;
        const inMonth = day >= 1 && day <= count;
        c.textContent = String(inMonth ? day : day < 1 ? prevCount + day : day - count);
        c.classList.toggle("out", !inMonth);
        const ev = inMonth ? eventOn(new Date(y, m, day)) : null;
        c.classList.toggle("holiday", !!ev && !ev.own);
        c.classList.toggle("mine", !!ev?.own);
        c.title = ev ? ev.name.replace(/_/g, " ") : "";
        c.classList.toggle("today", inMonth && day === now.getDate());
        c.classList.toggle("past", inMonth && day < now.getDate());
      });
      // ISO week of today.
      const t = new Date(Date.UTC(y, m, now.getDate()));
      const dow = t.getUTCDay() || 7;
      t.setUTCDate(t.getUTCDate() + 4 - dow);
      const wk = Math.ceil(((t.getTime() - Date.UTC(t.getUTCFullYear(), 0, 1)) / 86400000 + 1) / 7);
      setTerm(week, `[wk_${wk}]`);
      // The next date worth knowing about (today counts), up to a year ahead.
      const start = new Date(y, m, now.getDate());
      let name = "";
      let soon = "";
      for (let i = 0; i <= 366 && !name; i++) {
        const d = new Date(start.getTime() + i * DAY_MS + DAY_MS / 2); // midday: DST-proof
        const ev = eventOn(d);
        if (!ev) continue;
        name = `// ${ev.name}`;
        soon = i === 0 ? "[today]" : i === 1 ? "tomorrow" : `in_${i}d`;
      }
      setTerm(next, name);
      setTerm(when, soon);
    };
    const stop = everyTick(render);
    return {
      dates(d) {
        mine = d;
        shown = ""; // redraw with the new dates
        render();
      },
      dispose: stop,
    };
  },
};
export default calendar;
