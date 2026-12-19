// Animating effect settings over time: the base of every motion feature.
//
// Any setting of any effect layer can be moved from one value to another by a progress
// 0 → 1, following the same rules as the effect types promise (effects/types.ts):
//   number  → interpolates
//   colour  → "#rrggbb", per channel
//   boolean / option / text → steps at the halfway point
// The result is an overrides map for EffectStack (layer id → settings for this frame).
import type { Layer, ParamValue, Params } from "../effects/types";
import type { Easing } from "./types";

/** One setting of one layer, from → to. */
export interface ParamAnimation {
  layer: string;
  key: string;
  from: ParamValue;
  to: ParamValue;
}

const hex = (c: string) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
const toHex = (rgb: number[]) => `#${rgb.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, "0")).join("")}`;

/** A value part of the way from `a` to `b`. */
export function lerpValue(a: ParamValue, b: ParamValue, t: number): ParamValue {
  if (typeof a === "number" && typeof b === "number") return a + (b - a) * t;
  if (typeof a === "string" && typeof b === "string" && /^#[0-9a-f]{6}$/i.test(a) && /^#[0-9a-f]{6}$/i.test(b)) {
    const x = hex(a);
    const y = hex(b);
    return toHex(x.map((v, i) => v + (y[i] - v) * t));
  }
  return t < 0.5 ? a : b;
}

/** Overrides for a set of animations at progress t (already eased). */
export function animateParams(anims: ParamAnimation[], t: number, into = new Map<string, Params>()): Map<string, Params> {
  for (const a of anims) {
    const p = into.get(a.layer) ?? {};
    p[a.key] = lerpValue(a.from, a.to, t);
    into.set(a.layer, p);
  }
  return into;
}

/** The last enabled, visible layer running `effect` (what you actually see of it), if any. */
export function topLayer(layers: Layer[], effect: string): Layer | undefined {
  return [...layers].reverse().find((l) => l.enabled && l.effect === effect && l.opacity > 0.05);
}

export function ease(e: Easing, t: number): number {
  const x = Math.max(0, Math.min(1, t));
  switch (e) {
    case "ease_in":
      return x * x * x;
    case "ease_out":
      return 1 - (1 - x) ** 3;
    case "ease_in_out":
      return x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2;
    case "expo_in_out":
      return x === 0 || x === 1 ? x : x < 0.5 ? 2 ** (20 * x - 10) / 2 : (2 - 2 ** (-20 * x + 10)) / 2;
    default:
      return x;
  }
}
