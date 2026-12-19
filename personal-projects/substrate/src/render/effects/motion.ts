// Motion: effect settings that move by themselves, all the time (no wallpaper change needed).
//
// Any numeric setting of a layer (and the layer's opacity) can have a Motion. The slider's
// own value is the centre; the setting moves `amount` either side of it, following a shape:
//   smooth  a sine wave
//   drift   a slow random wander (smooth noise)
//   pulse   a quick rise, then a slow fall
//   step    jumps to a new random value every cycle
// `speed` is the length of one cycle in seconds; `offset` (0..1) shifts it in time so two
// moving settings don't move in step. Motions are saved with the preset, in Layer.motion.
//
// Time is the viewport's clock, which stops while the wallpaper is paused, so motion picks
// up exactly where it left off. A transition that animates a setting overrides the moved
// value while it runs and lands on it (it reads the moved value as its target), so handing
// back to the motion never jumps.
import type { EffectDef, Layer, Params } from "./types";

export const MOTION_SHAPES = ["smooth", "drift", "pulse", "step"] as const;
export type MotionShape = (typeof MOTION_SHAPES)[number];

export interface Motion {
  on: boolean;
  shape: MotionShape;
  /** Seconds per cycle. */
  speed: number;
  /** How far either side of the centre (the setting's own units). */
  amount: number;
  /** 0..1 of a cycle. */
  offset: number;
}

/** Motion key of the layer's opacity (not an effect setting). */
export const OPACITY_KEY = "@opacity";

export const SPEEDS = [0.25, 0.5, 1, 1.5, 2, 3, 4, 6, 8, 10, 12, 16, 20, 30, 45, 60, 90, 120];

const hash = (n: number) => {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
};
/** Stable number from a string (so each setting wanders its own way). */
const seedOf = (s: string) => {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return (h % 1000) + 0.5;
};

/** The shape at phase φ (cycles), -1..1. */
export function wave(shape: MotionShape, phase: number, seed: number): number {
  switch (shape) {
    case "drift": {
      // Value noise: random points one cycle apart, joined smoothly; plus a finer, fainter layer.
      const n = (x: number, s: number) => {
        const i = Math.floor(x);
        const f = x - i;
        const u = f * f * (3 - 2 * f);
        return (hash(i + s) * (1 - u) + hash(i + 1 + s) * u) * 2 - 1;
      };
      return Math.max(-1, Math.min(1, n(phase, seed) * 0.8 + n(phase * 2.7, seed + 57) * 0.3));
    }
    case "pulse": {
      const x = phase - Math.floor(phase);
      const rise = 0.12;
      const v = x < rise ? Math.sin((x / rise) * Math.PI * 0.5) : (1 - (x - rise) / (1 - rise)) ** 2.2;
      return v * 2 - 1;
    }
    case "step":
      return hash(Math.floor(phase) + seed) * 2 - 1;
    default:
      return Math.sin(phase * Math.PI * 2);
  }
}

export const motionOn = (m: Motion | undefined): m is Motion => !!m && m.on && m.amount > 0 && m.speed > 0;

export function hasMotion(layers: Layer[]): boolean {
  return layers.some((l) => l.enabled && l.motion && Object.values(l.motion).some(motionOn));
}

export function moveValue(m: Motion, center: number, min: number, max: number, time: number, seed: string): number {
  const phase = time / m.speed + m.offset;
  const v = center + m.amount * wave(m.shape, phase, seedOf(seed));
  return Math.max(min, Math.min(max, v));
}

/** The setting's range ({min,max,step}), opacity included; null if it isn't a number. */
export function rangeOf(def: EffectDef | undefined, key: string) {
  if (key === OPACITY_KEY) return { min: 0, max: 1, step: 0.01 };
  const p = def?.params.find((q) => q.key === key);
  return p?.type === "range" ? p : null;
}

/** A layer's settings (defaults filled in) moved to `time`, and its opacity. */
export function movedParams(def: EffectDef, layer: Layer, params: Params, time: number): { params: Params; opacity: number } {
  let opacity = layer.opacity;
  if (!layer.motion) return { params, opacity };
  let out = params;
  for (const [key, m] of Object.entries(layer.motion)) {
    if (!motionOn(m)) continue;
    const r = rangeOf(def, key);
    if (!r) continue;
    if (key === OPACITY_KEY) {
      opacity = moveValue(m, layer.opacity, 0, 1, time, layer.id + key);
      continue;
    }
    if (out === params) out = { ...params };
    out[key] = moveValue(m, Number(params[key]) || 0, r.min, r.max, time, layer.id + key);
  }
  return { params: out, opacity };
}

/** Layers as they are at `time` (copies, only where something moves): what transitions see. */
export function movedLayers(layers: Layer[], time: number, find: (id: string) => EffectDef | undefined, defaults: (def: EffectDef, p: Params) => Params): Layer[] {
  return layers.map((l) => {
    if (!l.motion || !Object.values(l.motion).some(motionOn)) return l;
    const def = find(l.effect);
    if (!def) return l;
    const m = movedParams(def, l, defaults(def, l.params), time);
    return { ...l, params: m.params, opacity: m.opacity };
  });
}

export const defaultMotion = (range: { min: number; max: number; step: number }): Motion => ({
  on: true,
  shape: "smooth",
  speed: 6,
  amount: Number(Math.max(range.step, (range.max - range.min) * 0.1).toFixed(6)),
  offset: 0,
});
