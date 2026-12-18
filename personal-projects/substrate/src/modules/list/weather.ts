// Weather:
//   > weather                       @shiremanstown_
//                                    ~ partly_cloudy
//                                    hi:42° | lo:27°
//   32 °f                        feels:26° | hum:71%
//                               wind:8mph | rain:10%
//                                sun:07:21-16:38
//   fri 44/30          sat 41/28          sun 38/25
import type { Weather } from "../../bridge";
import { setTerm, term } from "../../ui/term";
import { deg, el, handle, setText } from "../dom";
import type { ModuleDef } from "../types";

/** WMO weather codes (Open-Meteo) as snake_case words. */
export function condition(code: number): string {
  if (code === 0) return "clear_sky";
  if (code === 1) return "mainly_clear";
  if (code === 2) return "partly_cloudy";
  if (code === 3) return "overcast";
  if (code === 45 || code === 48) return "fog";
  if (code >= 51 && code <= 55) return "drizzle";
  if (code === 56 || code === 57) return "freezing_drizzle";
  if (code >= 61 && code <= 65) return "rain";
  if (code === 66 || code === 67) return "freezing_rain";
  if (code >= 71 && code <= 75) return "snow";
  if (code === 77) return "snow_grains";
  if (code >= 80 && code <= 82) return "showers";
  if (code === 85 || code === 86) return "snow_showers";
  if (code >= 95) return "thunderstorm";
  return "unknown";
}

const num = (n: number | null | undefined, unit = "") => (n === null || n === undefined || Number.isNaN(n) ? "--" : `${Math.round(n)}${unit}`);

const weather: ModuleDef = {
  id: "weather",
  name: "weather",
  order: 40,
  w: 15,
  h: 9,
  card: true,
  needs: { weather: true },
  mount(host) {
    host.classList.add("mod-weather");
    const city = term(handle("locating"));
    const head = el("div", "row");
    head.append(term("> weather"), city);

    const temp = el("span", "display big", "--");
    const left = el("div", "val");
    left.append(temp, term("°f"));
    const sky = term("~ --", "hi-word");
    const range = term("hi:--° | lo:--°");
    const feel = term("feels:--° | hum:--%");
    const wind = term("wind:--mph | rain:--%");
    const right = el("div", "side");
    const sun = term("sun:--");
    right.append(sky, range, feel, wind, sun);
    const hero = el("div", "hero");
    hero.append(left, right);

    // The next three days, spread across the bottom.
    const days = Array.from({ length: 3 }, () => term("--- --/--"));
    const foot = el("div", "row foot");
    foot.append(...days);
    host.append(head, hero, foot);

    return {
      weather(w: Weather) {
        const t = num(w.temp);
        setText(temp, t);
        // Three characters (100, -12) would need a wider card: shrink them to fit this one.
        temp.style.fontSize = t.length > 2 ? "3.9em" : "";
        setTerm(city, handle(w.city));
        setTerm(sky, `~ ${condition(w.code)}`);
        setTerm(range, `hi:${deg(w.hi)} | lo:${deg(w.lo)}`);
        setTerm(feel, `feels:${deg(w.feels)} | hum:${num(w.humidity, "%")}`);
        setTerm(wind, `wind:${num(w.wind)}mph | rain:${num(w.rain, "%")}`);
        setTerm(sun, w.sunrise && w.sunset ? `sun:${w.sunrise}-${w.sunset}` : "sun:--");
        const dayName = (iso: string) => new Date(`${iso}T12:00`).toLocaleDateString("en-US", { weekday: "short" }).toLowerCase();
        const next = w.days ?? [];
        days.forEach((t, i) => {
          const d = next[i];
          setTerm(t, d ? `${dayName(d.date)} ${num(d.hi)}/${num(d.lo)}` : "");
        });
      },
    };
  },
};
export default weather;
