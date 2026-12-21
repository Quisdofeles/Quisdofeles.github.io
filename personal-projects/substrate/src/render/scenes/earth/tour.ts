// Tour mode: while nobody touches the Earth it drifts, then dives into a striking place,
// lingers, pulls back out and picks another. Everything here is worked out from the wall clock
// (Date.now), so both monitors fly the same tour without talking to each other.
import { angleDiff, smooth } from "./geo";

export interface Place {
  name: string;
  lat: number;
  lon: number;
  /** How close to come, in km above the ground. */
  km: number;
}

/** Mountains, canyons, coasts, deltas, deserts, and big cities (at their best at night). */
export const PLACES: Place[] = [
  { name: "grand_canyon", lat: 36.1, lon: -112.1, km: 45 },
  { name: "himalaya_everest", lat: 27.99, lon: 86.92, km: 70 },
  { name: "swiss_alps", lat: 46.55, lon: 8.0, km: 60 },
  { name: "patagonia", lat: -50.95, lon: -73.15, km: 70 },
  { name: "namib_sand_sea", lat: -24.75, lon: 15.3, km: 60 },
  { name: "richat_structure", lat: 21.12, lon: -11.4, km: 70 },
  { name: "nile_delta", lat: 30.7, lon: 31.1, km: 140 },
  { name: "tokyo", lat: 35.68, lon: 139.76, km: 45 },
  { name: "new_york", lat: 40.73, lon: -73.98, km: 30 },
  { name: "los_angeles", lat: 34.03, lon: -118.25, km: 55 },
  { name: "dubai", lat: 25.12, lon: 55.15, km: 30 },
  { name: "venice_lagoon", lat: 45.42, lon: 12.32, km: 30 },
  { name: "iceland", lat: 64.9, lon: -18.6, km: 220 },
  { name: "great_barrier_reef", lat: -18.6, lon: 147.2, km: 120 },
  { name: "bahamas_banks", lat: 24.2, lon: -76.6, km: 120 },
  { name: "amazon_manaus", lat: -3.12, lon: -59.9, km: 60 },
  { name: "hawaii_big_island", lat: 19.6, lon: -155.5, km: 110 },
  { name: "mount_fuji", lat: 35.36, lon: 138.73, km: 40 },
  { name: "kamchatka_volcanoes", lat: 56.1, lon: 160.6, km: 120 },
  { name: "greenland_fjords", lat: 70.6, lon: -24.5, km: 150 },
  { name: "norway_fjords", lat: 61.9, lon: 6.9, km: 90 },
  { name: "uluru", lat: -25.34, lon: 131.04, km: 35 },
  { name: "ganges_delta", lat: 22.0, lon: 89.3, km: 160 },
  { name: "istanbul_bosphorus", lat: 41.06, lon: 29.03, km: 35 },
  { name: "hong_kong", lat: 22.32, lon: 114.17, km: 40 },
  { name: "singapore_strait", lat: 1.3, lon: 103.85, km: 50 },
  { name: "paris", lat: 48.86, lon: 2.35, km: 35 },
  { name: "london", lat: 51.5, lon: -0.12, km: 40 },
  { name: "rio_de_janeiro", lat: -22.93, lon: -43.2, km: 40 },
  { name: "cape_peninsula", lat: -34.2, lon: 18.45, km: 60 },
  { name: "salar_de_uyuni", lat: -20.2, lon: -67.55, km: 110 },
  { name: "death_valley", lat: 36.35, lon: -116.9, km: 70 },
  { name: "san_francisco_bay", lat: 37.75, lon: -122.3, km: 45 },
  { name: "mississippi_delta", lat: 29.2, lon: -89.4, km: 90 },
  { name: "dead_sea", lat: 31.5, lon: 35.5, km: 70 },
  { name: "lake_baikal", lat: 53.2, lon: 107.8, km: 260 },
  { name: "atacama_coast", lat: -23.6, lon: -70.4, km: 90 },
  { name: "sahara_ergs", lat: 30.4, lon: 7.8, km: 120 },
];

const EARTH_KM = 6371;
const rad = Math.PI / 180;
/** Height between dives (Earth radii): the whole planet in view. */
const CRUISE = 2.2;

const hash = (n: number) => {
  let h = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

/** Which place stop `k` visits (never the same as the one before). */
function placeAt(k: number) {
  const a = Math.floor(hash(k) * PLACES.length);
  const b = Math.floor(hash(k - 1) * PLACES.length);
  return PLACES[a === b ? (a + 1) % PLACES.length : a];
}

export interface TourTarget {
  lat: number;
  lon: number;
  /** Earth radii above the ground. */
  alt: number;
  /** The place being visited, while close to it. */
  name: string | null;
}

/**
 * Where the tour camera is at `ms` (wall clock). One stop lasts `period` seconds:
 * fly over (first 30%), descend (to 45%), linger (to 75%), climb back out, drift.
 */
export function tourAt(ms: number, period: number): TourTarget {
  const s = ms / 1000;
  const k = Math.floor(s / period);
  const t = s / period - k;
  const from = placeAt(k - 1);
  const to = placeAt(k);
  const low = Math.max(15, to.km) / EARTH_KM;
  // Across: great-circle-ish (shortest way round) while high up.
  const a = smooth(t / 0.32);
  const lat = (from.lat + (to.lat - from.lat) * a) * rad;
  const lon = from.lon * rad + angleDiff(to.lon * rad, from.lon * rad) * a;
  // Down and back up, on a log scale (so the descent feels even all the way).
  const down = smooth((t - 0.22) / 0.25) * (1 - smooth((t - 0.75) / 0.2));
  const alt = Math.exp(Math.log(CRUISE) + (Math.log(low) - Math.log(CRUISE)) * down);
  // A slow drift while lingering, so it never sits dead still.
  const drift = (t - 0.5) * 0.6 * low;
  return { lat, lon: lon + drift / Math.max(0.2, Math.cos(lat)), alt, name: down > 0.8 ? to.name : null };
}
