// Geometry for the Earth: the unit sphere, Web Mercator tiles (the z/x/y scheme map tiles use),
// and where the sun is right now.
//
// World axes: +y through the north pole, longitude 0 faces +z, +x is 90°E.

export type Vec3 = [number, number, number];

export const dir = (lat: number, lon: number): Vec3 => [Math.cos(lat) * Math.sin(lon), Math.sin(lat), Math.cos(lat) * Math.cos(lon)];
export const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
export const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
export const norm = (a: Vec3): Vec3 => scale(a, 1 / (len(a) || 1));
export const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** Mercator y (0 = north edge, 1 = south edge) → latitude (radians). */
export const mercLat = (my: number) => Math.atan(Math.sinh(Math.PI * (1 - 2 * my)));
/** Latitude (radians) → mercator y. */
export const latMerc = (lat: number) => (1 - Math.log(Math.tan(lat) + 1 / Math.cos(lat)) / Math.PI) / 2;
/** Mercator x (0..1) → longitude (radians). */
export const mercLon = (mx: number) => mx * 2 * Math.PI - Math.PI;
/** Highest latitude Web Mercator tiles reach (±85.05°); the caps beyond come from the base map. */
export const MERC_LIMIT = mercLat(0);

/** A point of tile z/x/y at (u, v) inside it (0..1, v down). */
export function tilePoint(z: number, x: number, y: number, u: number, v: number): { lat: number; lon: number } {
  const n = 2 ** z;
  return { lat: mercLat((y + v) / n), lon: mercLon((x + u) / n) };
}

/** Shortest signed difference a − b between two angles. */
export function angleDiff(a: number, b: number) {
  let d = (a - b) % (2 * Math.PI);
  if (d > Math.PI) d -= 2 * Math.PI;
  if (d < -Math.PI) d += 2 * Math.PI;
  return d;
}

/**
 * The point on Earth the sun is straight above at this moment (low-precision solar
 * position, good to a fraction of a degree: plenty for a day/night line).
 */
export function subsolar(ms: number): { lat: number; lon: number } {
  const d = ms / 86400000 + 2440587.5 - 2451545.0; // days since J2000
  const rad = Math.PI / 180;
  const L = (280.46 + 0.9856474 * d) % 360;
  const g = ((357.528 + 0.9856003 * d) % 360) * rad;
  const lambda = (L + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * rad;
  const eps = (23.439 - 0.0000004 * d) * rad;
  const decl = Math.asin(Math.sin(eps) * Math.sin(lambda));
  const ra = Math.atan2(Math.cos(eps) * Math.sin(lambda), Math.cos(lambda));
  const gmst = ((18.697374558 + 24.06570982441908 * d) % 24) * 15 * rad;
  return { lat: decl, lon: angleDiff(ra - gmst, 0) };
}

export const smooth = (t: number) => {
  const x = Math.max(0, Math.min(1, t));
  return x * x * (3 - 2 * x);
};
