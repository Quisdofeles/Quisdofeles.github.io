// The transition system's contracts.
//
// Every wallpaper has an ENTRANCE and an EXIT. Both are transition presets: a list of
// transition layers, saved as plain JSON like effect presets (ui.transitions). A preset is
// written as an entrance (hidden → shown); as an exit it simply plays backwards (an ASCII
// ramp that resolves coarse → fine on the way in goes fine → coarse on the way out).
//
// Layers have a place in time: each starts with the previous layer or after it ends, and has
// its own duration and easing. They apply in list order, each over the result of the last.
//
// Two kinds of transition:
//   reveal  — takes the image from black to shown (dissolve, wipe, slices, fade, cut).
//   resolve — changes how the shown image looks until it settles (the ASCII ramp). A preset
//             whose first layers are all "resolve" gets a short fade from black so every
//             entrance still starts from black (and every exit ends there).
//
// A transition may also animate the wallpaper's OWN effect settings (the ASCII ramp animates
// the wallpaper's ASCII cell size): see ./animate.ts. The saved effect preset is never touched;
// the animated values only live for the frame.
import type { ParamDef, Layer, ParamValue, Params } from "../effects/types";
import type { FrameInfo, RenderTarget } from "../types";

export const EASINGS = ["linear", "ease_in", "ease_out", "ease_in_out", "expo_in_out"] as const;
export type Easing = (typeof EASINGS)[number];

export const STARTS = ["with_previous", "after_previous"] as const;
export type Start = (typeof STARTS)[number];

export interface TransitionLayer {
  /** Unique within its preset. */
  id: string;
  /** Transition id (fx/*.ts). */
  fx: string;
  enabled: boolean;
  start: Start;
  /** Milliseconds. */
  duration: number;
  easing: Easing;
  params: Params;
  /** Settings of the wallpaper's own effect this layer moves while it runs (see EffectAnimation). */
  animate?: EffectAnimation[];
}

/**
 * One setting of the wallpaper's own effect, moved over a transition layer's time: from
 * `from` to the wallpaper's own value on the way in (backwards on the way out). Applies to
 * the top layer running `effect`; does nothing on a wallpaper without that effect.
 */
export interface EffectAnimation {
  effect: string;
  key: string;
  from: ParamValue;
}

export interface TransitionPreset {
  id: string;
  name: string;
  layers: TransitionLayer[];
  created: number;
}

/** What a transition gets each frame. */
export interface TransitionContext {
  /** The image so far (premultiplied RGBA: alpha = how visible it is). */
  input: WebGLTexture;
  output: RenderTarget;
  /** 0 = hidden / start state → 1 = fully shown, eased. */
  p: number;
  /** Same, before easing (for things that should move at an even pace, like flicker). */
  linear: number;
  frame: FrameInfo;
  dpr: number;
  /** Milliseconds since this transition layer started (for flicker and noise animation). */
  elapsed: number;
  /** Playing as an exit (backwards). Most transitions ignore it; a CRT powers off differently. */
  exit: boolean;
}

export interface TransitionInstance {
  /**
   * The wallpaper's own effect settings to use this frame (layer id → settings), or null.
   * `own` is the wallpaper's effect stack. Returning overrides also tells render() that the
   * wallpaper's own effect carries the look (`ownCarries`).
   */
  animate?(own: Layer[], p: number, params: Params): Map<string, Params> | null;
  render(gl: WebGL2RenderingContext, ctx: TransitionContext, params: Params, ownCarries: boolean): void;
  dispose(gl: WebGL2RenderingContext): void;
}

export interface TransitionFx {
  /** Stable id, saved in presets. snake_case. */
  id: string;
  /** Shown in the editor. snake_case. */
  name: string;
  order: number;
  kind: "reveal" | "resolve";
  /** Default duration (ms); 0 = instant (cut). */
  duration: number;
  /** Instant transitions have no duration or easing to set. */
  instant?: boolean;
  params: ParamDef[];
  create(gl: WebGL2RenderingContext): TransitionInstance;
}
