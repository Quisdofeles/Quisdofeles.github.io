// Weather:
//   > outside_temp              @shiremanstown_
//   34°f                         ~ partly_cloudy
//                               hi:38° | lo:27°
import type { Weather } from "../../bridge";
import { setTerm, term } from "../../ui/term";
import { el, handle, setText } from "../dom";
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

const deg = (n: number | null | undefined) => (n === null || n === undefined || Number.isNaN(n) ? "--" : `${Math.round(n)}°`);

const weather: ModuleDef = {
  id: "weather",
  name: "weather",
  order: 40,
  w: 22,
  h: 7,
  card: true,
  needs: { weather: true },
  mount(host) {
    host.classList.add("mod-pair", "mod-weather");
    const city = term(handle("locating"));
    const top = el("div", "row");
    top.append(term("> outside_temp"), city);

    const num = el("span", "display big", "--");
    const left = el("div", "val");
    left.append(num, term("°f", "unit"));
    const sky = term("~ --");
    const range = term("hi:--° | lo:--°");
    const right = el("div", "side");
    right.append(sky, range);
    const bottom = el("div", "bottom");
    bottom.append(left, right);
    host.append(top, bottom);
    return {
      weather(w: Weather) {
        setText(num, Number.isNaN(w.temp) ? "--" : String(Math.round(w.temp)));
        setTerm(city, handle(w.city));
        setTerm(sky, `~ ${condition(w.code)}`);
        setTerm(range, `hi:${deg(w.hi)} | lo:${deg(w.lo)}`);
      },
    };
  },
};
export default weather;
