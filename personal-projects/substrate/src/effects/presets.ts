// Effect presets: saved mixer settings (see ../render/effects/types.ts → Preset).
//
// Stored in settings.json under ui.presets (id → Preset). The starters below are copied in
// once (ui.flags.presetsSeeded), after which they are ordinary presets: edit, duplicate or
// delete them like any other. Each is a small example of how layers combine.
import { findEffect, newLayerId, withDefaults } from "../render/effects/registry";
import type { Layer, Params, Preset } from "../render/effects/types";
import type { Motion } from "../render/effects/motion";

const layer = (effect: string, params: Params = {}, extra: Partial<Layer> = {}): Layer => ({
  id: newLayerId(),
  effect,
  enabled: true,
  opacity: 1,
  blend: "normal",
  params: withDefaults(findEffect(effect)!, params),
  ...extra,
});
// (A layer's motion goes in `extra`: { motion: { cell_size: {...} } }.)

export function starterPresets(): Preset[] {
  const t = 1;
  return [
    {
      id: "starter_ascii_fine",
      name: "ascii_fine",
      created: t,
      layers: [
        layer("ascii", { cell_size: 5, charset: "classic", color_mode: "source", gamma: 1.7, dark_threshold: 0.03 }),
        layer("vignette", { amount: 0.35, size: 0.9, softness: 0.6 }),
      ],
    },
    {
      id: "starter_ascii_chunky",
      name: "ascii_chunky",
      created: t + 1,
      layers: [
        layer("ascii", { cell_size: 14, cell_aspect: 1.4, charset: "blocks", background: "dimmed_source", bg_dim: 0.15 }),
        layer("grain", { amount: 0.08 }),
      ],
    },
    {
      id: "starter_led_matrix",
      name: "led_matrix",
      created: t + 2,
      layers: [
        layer("matrix", { shape: "circle", cell_size: 9, gap: 0.3, glow: 0.5, led_shading: 1, unlit_brightness: 0.06 }),
        layer("bloom", { threshold: 0.45, intensity: 0.6, radius: 10 }),
      ],
    },
    {
      id: "starter_pixel_retro",
      name: "pixel_retro",
      created: t + 3,
      layers: [
        layer("color", { saturation: 1.25, contrast: 1.1 }),
        layer("matrix", { shape: "rounded", cell_size: 10, gap: 0.08, colors: 6, glow: 0, led_shading: 0, show_unlit: false }),
        layer("vignette", { amount: 0.4 }),
      ],
    },
    {
      id: "starter_crt_terminal",
      name: "crt_terminal",
      created: t + 4,
      layers: [
        layer("ascii", { cell_size: 7, charset: "classic", color_mode: "single", color: "#8dffb0", contrast: 1.2 }),
        layer("bloom", { threshold: 0.3, intensity: 0.9, radius: 6 }),
        layer("crt", { line_density: 540, line_strength: 0.4, curvature: 0.12, rgb_mask: false, flicker: 0.15 }),
        layer("chromatic", { amount: 1.5, mode: "radial" }),
      ],
    },
    {
      id: "starter_film_grain",
      name: "film_grain",
      created: t + 5,
      layers: [
        layer("color", { saturation: 0.85, contrast: 1.1 }),
        layer("grain", { amount: 0.16, size: 1.6 }, { blend: "overlay", opacity: 0.8 }),
        layer("vignette", { amount: 0.55 }),
      ],
    },
  ];
}

const moving = (shape: Motion["shape"], speed: number, amount: number, offset = 0): Motion => ({ on: true, shape, speed, amount, offset });

/** v0.11: presets that show off motion (added once, flags.motionPresetsSeeded). */
export function motionPresets(): Preset[] {
  const t = 10;
  return [
    {
      id: "starter_breathing",
      name: "breathing",
      created: t,
      layers: [
        layer("ascii", { cell_size: 9, charset: "classic", gamma: 1.4 }, { motion: { cell_size: moving("smooth", 6, 1.5) } }),
        layer("vignette", { amount: 0.35 }),
      ],
    },
    {
      id: "starter_flicker",
      name: "flicker",
      created: t + 1,
      layers: [
        layer("color", { brightness: -0.02, contrast: 1.05 }, { motion: { brightness: moving("drift", 1.2, 0.06), contrast: moving("step", 0.35, 0.04, 0.3) } }),
        layer("crt", { line_density: 480, line_strength: 0.25, curvature: 0.04, rgb_mask: false, flicker: 0.35 }),
      ],
    },
    {
      id: "starter_shimmer",
      name: "shimmer",
      created: t + 2,
      layers: [layer("ascii", { cell_size: 7, charset: "classic", gamma: 1.5, cycle: true, cycle_neighbors: 5, cycle_speed: 4, cycle_sync: 0 })],
    },
    {
      id: "starter_signal",
      name: "signal",
      created: t + 3,
      layers: [
        layer("crt", { line_density: 420, line_strength: 0.4, curvature: 0.06, rgb_mask: false, flicker: 0.1, roll_speed: 0.6 }),
        layer("chromatic", { amount: 3, mode: "radial" }, { motion: { amount: moving("pulse", 5, 3) } }),
      ],
    },
  ];
}

/** v0.15: halftone starters (added once, flags.halftoneSeeded). */
export function halftonePresets(): Preset[] {
  const t = 20;
  return [
    { id: "starter_halftone", name: "halftone", created: t, layers: [layer("halftone", { dot_size: 9, shape: "circle", color_mode: "image" })] },
    {
      id: "starter_newsprint",
      name: "newsprint",
      created: t + 1,
      layers: [layer("halftone", { dot_size: 7, color_mode: "cmyk", contrast: 1.1 }), layer("grain", {})],
    },
  ];
}

/**
 * v0.11: led_matrix and pixelate became one matrix effect. Converts old layers in place
 * (settings renamed, the look kept); true if anything changed.
 */
export function migrateLayers(layers: Layer[]): boolean {
  let changed = false;
  for (const l of layers) {
    const p = l.params ?? {};
    if (l.effect === "led") {
      l.effect = "matrix";
      l.params = withDefaults(findEffect("matrix")!, {
        shape: "circle",
        cell_size: p.dot_size ?? 8,
        gap: p.spacing ?? 0.25,
        glow: p.glow ?? 0.5,
        led_shading: 1,
        colors: 32,
        show_unlit: p.show_unlit ?? true,
        unlit_brightness: p.unlit_brightness ?? 0.06,
      });
      if (l.motion) l.motion = renameKeys(l.motion, { dot_size: "cell_size", spacing: "gap" });
      changed = true;
    } else if (l.effect === "pixelate") {
      l.effect = "matrix";
      l.params = withDefaults(findEffect("matrix")!, {
        shape: p.shape ?? "square",
        cell_size: p.block_size ?? 10,
        gap: p.gap ?? 0,
        colors: p.colors ?? 32,
        glow: p.glow ?? 0,
        led_shading: 0,
        show_unlit: false,
      });
      if (l.motion) l.motion = renameKeys(l.motion, { block_size: "cell_size" });
      changed = true;
    }
  }
  return changed;
}

function renameKeys<T>(o: Record<string, T>, names: Record<string, string>): Record<string, T> {
  return Object.fromEntries(Object.entries(o).map(([k, v]) => [names[k] ?? k, v]));
}

/** Presets in library order. */
export const sortPresets = (all: Record<string, Preset>) =>
  Object.values(all).filter((p) => p && Array.isArray(p.layers)).sort((a, b) => a.created - b.created);

/** "preset_07": the next free number. */
export function nextPresetName(all: Record<string, Preset>) {
  let max = 0;
  for (const p of Object.values(all)) {
    const m = /^preset_(\d+)$/.exec(p?.name ?? "");
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `preset_${String(max + 1).padStart(2, "0")}`;
}

export const newPresetId = () => `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** A deep copy whose layers have fresh ids (duplicate, or edit without touching the original). */
export function clonePreset(p: Preset, overrides: Partial<Preset> = {}): Preset {
  const copy = structuredClone(p);
  copy.layers.forEach((l) => (l.id = newLayerId()));
  return { ...copy, ...overrides };
}

/** Names are snake_case like everything else: lowercase, spaces → _, only a-z 0-9 _ - . */
export const cleanName = (s: string) =>
  s.trim().toLowerCase().replace(/\s+/g, "_").replace(/[^a-z0-9_\-.]/g, "").slice(0, 32);
