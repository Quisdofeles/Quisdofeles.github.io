// The effects library: presets the user picks on the wallpaper.
// An effect preset is a stack of GPU passes (see ../types.ts → Pass) applied to the media.
//
// Adding an effect: write a Pass (a FullscreenPass with your fragment shader is usually
// enough), then add a preset here. Coming next:
// - ASCII: one pass using ./lib/glyphAtlas.ts — per cell, pick a glyph by brightness and
//   tint it with the source colour. Cell size is a uniform, so it can be animated.
// - LED dot matrix: pass 1 draws round dots on a dark grid; pass 2-3 blur them (glow);
//   pass 4 adds the glow back over the dots (uses ctx.source / previous outputs).
import type { EffectPreset } from "../types";
import { PassThrough } from "./passthrough";

export const EFFECTS: EffectPreset[] = [
  {
    id: "clean",
    name: "Clean",
    description: "No effect: the media as it is (placeholder pass-through).",
    create: () => [new PassThrough()],
  },
];

export const DEFAULT_EFFECT = "clean";

export function findEffect(id: string | undefined): EffectPreset {
  return EFFECTS.find((e) => e.id === id) ?? EFFECTS.find((e) => e.id === DEFAULT_EFFECT)!;
}
