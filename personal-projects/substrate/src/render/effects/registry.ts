// Every effect in ./fx/ (one file each, default export = EffectDef), collected at build time.
// Adding an effect is just adding a file there.
import type { EffectDef, Layer, Params } from "./types";

const modules = import.meta.glob<{ default: EffectDef }>("./fx/*.ts", { eager: true });

export const EFFECTS: EffectDef[] = Object.values(modules)
  .map((m) => m.default)
  .sort((a, b) => a.order - b.order);

export function findEffect(id: string): EffectDef | undefined {
  return EFFECTS.find((e) => e.id === id);
}

/** Every setting of an effect at its default. */
export function defaultParams(def: EffectDef): Params {
  return Object.fromEntries(def.params.map((p) => [p.key, p.default]));
}

/** Settings with defaults filled in for anything missing (older presets, new settings). */
export function withDefaults(def: EffectDef, p: Params): Params {
  return { ...defaultParams(def), ...p };
}

let seq = 0;
export const newLayerId = () => `l${Date.now().toString(36)}${(seq++).toString(36)}`;

export function newLayer(effect: string): Layer {
  const def = findEffect(effect)!;
  return { id: newLayerId(), effect, enabled: true, opacity: 1, blend: "normal", params: defaultParams(def) };
}
