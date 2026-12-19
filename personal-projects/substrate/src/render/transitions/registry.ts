// The transitions library: every transition in ./fx/ (one file each, default export =
// TransitionFx), collected at build time. Adding a transition is just adding a file there.
import { defaultParams as effectDefaults } from "../effects/registry";
import type { Params } from "../effects/types";
import type { TransitionFx, TransitionLayer, TransitionPreset } from "./types";

const modules = import.meta.glob<{ default: TransitionFx }>("./fx/*.ts", { eager: true });

export const TRANSITIONS: TransitionFx[] = Object.values(modules)
  .map((m) => m.default)
  .sort((a, b) => a.order - b.order);

export function findFx(id: string): TransitionFx | undefined {
  return TRANSITIONS.find((t) => t.id === id);
}

/** Settings with defaults filled in for anything missing (older presets, new settings). */
export function fxParams(fx: TransitionFx, p: Params): Params {
  return { ...effectDefaults({ params: fx.params } as never), ...p };
}

let seq = 0;
export const newTransitionLayerId = () => `t${Date.now().toString(36)}${(seq++).toString(36)}`;

export function newTransitionLayer(fx: string): TransitionLayer {
  const def = findFx(fx)!;
  return {
    id: newTransitionLayerId(),
    fx,
    enabled: true,
    start: "with_previous",
    duration: def.duration,
    easing: "ease_in_out",
    params: fxParams(def, {}),
  };
}

/** When nothing is set: a quick crossfade (user's spec). */
export const QUICK_FADE: TransitionPreset = {
  id: "__quick_fade",
  name: "quick_crossfade",
  layers: [{ id: "q", fx: "crossfade", enabled: true, start: "with_previous", duration: 400, easing: "ease_in_out", params: {} }],
  created: 0,
};

/** Each enabled layer's place in time (ms), and the preset's total length. */
export function timeline(preset: TransitionPreset): { spans: { layer: TransitionLayer; start: number; end: number }[]; total: number } {
  const spans: { layer: TransitionLayer; start: number; end: number }[] = [];
  let prevStart = 0;
  let prevEnd = 0;
  for (const layer of preset.layers) {
    const fx = findFx(layer.fx);
    if (!layer.enabled || !fx) continue;
    const start = spans.length === 0 ? 0 : layer.start === "after_previous" ? prevEnd : prevStart;
    const end = start + (fx.instant ? 0 : Math.max(0, layer.duration));
    spans.push({ layer, start, end });
    prevStart = start;
    prevEnd = end;
  }
  return { spans, total: spans.reduce((m, s) => Math.max(m, s.end), 0) };
}
