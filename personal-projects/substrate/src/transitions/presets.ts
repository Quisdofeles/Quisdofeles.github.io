// Transition presets: saved editor settings (see ../render/transitions/types.ts).
//
// Stored in settings.json under ui.transitions (id → TransitionPreset). One starter per
// transition is copied in once (ui.flags.transitionsSeeded); after that they're ordinary
// presets to edit, duplicate or delete. A wallpaper picks its entrance and exit from these.
import { TRANSITIONS, newTransitionLayer, newTransitionLayerId } from "../render/transitions/registry";
import type { TransitionPreset } from "../render/transitions/types";

export function starterTransitions(): TransitionPreset[] {
  return TRANSITIONS.map((fx, i) => {
    const layer = newTransitionLayer(fx.id);
    // Even pace suits a plain fade and a wipe; the rest ease.
    if (fx.id === "scan_wipe" || fx.id === "crt_power") layer.easing = "linear";
    return { id: `starter_t_${fx.id}`, name: fx.name, created: 1 + i, layers: [layer] };
  });
}

/** Presets in library order. */
export const sortTransitions = (all: Record<string, TransitionPreset>) =>
  Object.values(all).filter((p) => p && Array.isArray(p.layers)).sort((a, b) => a.created - b.created);

/** "transition_03": the next free number. */
export function nextTransitionName(all: Record<string, TransitionPreset>) {
  let max = 0;
  for (const p of Object.values(all)) {
    const m = /^transition_(\d+)$/.exec(p?.name ?? "");
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `transition_${String(max + 1).padStart(2, "0")}`;
}

export const newTransitionId = () => `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** A deep copy whose layers have fresh ids. */
export function cloneTransition(p: TransitionPreset, overrides: Partial<TransitionPreset> = {}): TransitionPreset {
  const copy = structuredClone(p);
  copy.layers.forEach((l) => (l.id = newTransitionLayerId()));
  return { ...copy, ...overrides };
}
