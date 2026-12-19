// The effect system's contracts.
//
// An effect preset is a STACK OF LAYERS. Each layer runs one effect (a GPU pass, or a few)
// over the layer below it, then mixes the result back in with its own opacity and blend mode.
// A preset is nothing but saved mixer settings: plain JSON (see Layer, Preset).
//
// Every setting is a plain value, so transitions can animate any of them later:
//   range  → number         interpolate
//   color  → "#rrggbb"      interpolate per channel
//   toggle → boolean        steps (or 0..1 when animated)
//   select → option value   steps
//   text   → string         steps (only the custom ASCII character set uses it)
// Layer opacity (number) and blend (option) follow the same rules.
//
// Adding an effect = adding ONE file in ./fx/ that default-exports an EffectDef.
// The registry picks it up by itself; the mixer builds its controls from `params`.
import type { FrameInfo, RenderTarget } from "../types";
import type { Motion } from "./motion";

export type ParamValue = number | boolean | string;
export type Params = Record<string, ParamValue>;

interface ParamBase {
  /** Key in the layer's params (snake_case: it is shown as-is in the mixer). */
  key: string;
  /** Show this control only when it returns true (e.g. custom characters only for charset=custom). */
  when?: (p: Params) => boolean;
}
export interface RangeParam extends ParamBase {
  type: "range";
  min: number;
  max: number;
  step: number;
  default: number;
  /** Shown after the value: "px", "%", "°"... */
  unit?: string;
}
export interface SelectParam extends ParamBase {
  type: "select";
  options: string[];
  default: string;
}
export interface ToggleParam extends ParamBase {
  type: "toggle";
  default: boolean;
}
export interface ColorParam extends ParamBase {
  type: "color";
  default: string;
}
export interface TextParam extends ParamBase {
  type: "text";
  default: string;
}
export type ParamDef = RangeParam | SelectParam | ToggleParam | ColorParam | TextParam;

/** What an effect gets every frame. */
export interface EffectContext {
  /** The layer below (the fitted media for the first layer). */
  input: WebGLTexture;
  output: RenderTarget;
  frame: FrameInfo;
  /** CSS px → device px. Size settings are in CSS px so they look the same on every monitor. */
  dpr: number;
  /** A scratch target owned by this layer (same index → same target), e.g. for blur passes. */
  temp(index: number, width: number, height: number): RenderTarget;
  /** Ask for another frame (e.g. a font finished loading). */
  invalidate(): void;
}

export interface EffectInstance {
  /** Needs a new frame every display refresh with these settings (grain, flicker...). */
  animated?(p: Params): boolean;
  render(gl: WebGL2RenderingContext, ctx: EffectContext, p: Params): void;
  dispose(gl: WebGL2RenderingContext): void;
}

export interface EffectDef {
  /** Stable id, saved in presets. snake_case. */
  id: string;
  /** Shown in the mixer. snake_case, like everything in the UI. */
  name: string;
  /** Sort order in the mixer's add list. */
  order: number;
  params: ParamDef[];
  create(gl: WebGL2RenderingContext): EffectInstance;
}

export const BLENDS = ["normal", "add", "screen", "multiply", "overlay"] as const;
export type BlendMode = (typeof BLENDS)[number];

export interface Layer {
  /** Unique within its preset (keeps GPU state when layers are reordered). */
  id: string;
  effect: string;
  enabled: boolean;
  /** 0..1 */
  opacity: number;
  blend: BlendMode;
  params: Params;
  /** Settings that move by themselves (setting key, or "@opacity" → motion). See ./motion.ts. */
  motion?: Record<string, Motion>;
}

export interface Preset {
  id: string;
  name: string;
  layers: Layer[];
  /** For ordering in the library. */
  created: number;
}
