// Runs a preset's layer stack on the GPU, bottom to top.
//
//   media ─▶ layer 1 ─▶ layer 2 ─▶ ... ─▶ result
//
// Each layer renders its effect from the layer below. If it is at full opacity with the
// "normal" blend, that IS the result (one pass). Otherwise its effect goes to a scratch
// target and a blend pass mixes it over the layer below.
//
// Settings are read every frame straight from the Layer objects, so the mixer can change
// them live without rebuilding anything. Transitions animate them through `overrides`
// (layer id → settings to use this frame instead), never by touching the saved layers. GPU
// state is kept per layer id: reordering or toggling layers never recompiles shaders.
import { FullscreenPass, deleteTarget, ensureTarget } from "../gl";
import type { FrameInfo, RenderTarget } from "../types";
import { findEffect, withDefaults } from "./registry";
import { hasMotion, movedParams } from "./motion";
import { BLENDS, type EffectInstance, type Layer, type Params } from "./types";

const BLEND = /* glsl */ `#version 300 es
precision highp float;
in vec2 v_uv; out vec4 o;
uniform sampler2D u_base; uniform sampler2D u_layer;
uniform float u_opacity; uniform float u_mode;
void main() {
  vec3 a = texture(u_base, v_uv).rgb;
  vec3 b = texture(u_layer, v_uv).rgb;
  vec3 c = b;
  if (u_mode > 3.5)      c = mix(2.0 * a * b, 1.0 - 2.0 * (1.0 - a) * (1.0 - b), step(0.5, a)); // overlay
  else if (u_mode > 2.5) c = a * b;                                                           // multiply
  else if (u_mode > 1.5) c = 1.0 - (1.0 - a) * (1.0 - b);                                     // screen
  else if (u_mode > 0.5) c = min(a + b, 1.0);                                                 // add
  o = vec4(mix(a, c, u_opacity), 1.0);
}`;

interface Live {
  effect: string;
  inst: EffectInstance;
  temps: (RenderTarget | null)[];
}

export class EffectStack {
  private list: Layer[] = [];
  private live = new Map<string, Live>();
  private ping: RenderTarget | null = null;
  private pong: RenderTarget | null = null;
  private scratch: RenderTarget | null = null;
  private blend: FullscreenPass | null = null;
  /** Per layer id: settings that win over the layer's own for now (transitions set this per frame). */
  overrides: Map<string, Params> | null = null;

  constructor(private invalidate: () => void) {}

  /** Replace the layers (same objects may be passed again after edits: that's fine). */
  setLayers(layers: Layer[]) {
    this.list = layers;
  }

  get layers(): Layer[] {
    return this.list;
  }

  get animated() {
    if (hasMotion(this.list)) return true;
    return this.list.some((l) => {
      if (!l.enabled) return false;
      const def = findEffect(l.effect);
      const live = this.live.get(l.id);
      return !!def && !!live?.inst.animated?.(withDefaults(def, l.params));
    });
  }

  private instance(gl: WebGL2RenderingContext, layer: Layer): Live | null {
    let live = this.live.get(layer.id);
    if (live && live.effect !== layer.effect) {
      this.drop(gl, layer.id);
      live = undefined;
    }
    if (live) return live;
    const def = findEffect(layer.effect);
    if (!def) return null;
    try {
      live = { effect: layer.effect, inst: def.create(gl), temps: [] };
    } catch (err) {
      console.error(`[substrate] effect ${layer.effect} failed to start`, err);
      return null;
    }
    this.live.set(layer.id, live);
    return live;
  }

  private drop(gl: WebGL2RenderingContext, id: string) {
    const live = this.live.get(id);
    if (!live) return;
    live.inst.dispose(gl);
    for (const t of live.temps) deleteTarget(gl, t);
    this.live.delete(id);
  }

  render(gl: WebGL2RenderingContext, input: WebGLTexture, frame: FrameInfo, dpr: number): WebGLTexture {
    // Free GPU state of layers that are gone.
    const ids = new Set(this.list.map((l) => l.id));
    for (const id of [...this.live.keys()]) if (!ids.has(id)) this.drop(gl, id);

    // A layer whose opacity moves may be at 0 now but not later: it stays in the list.
    const active = this.list.filter((l) => l.enabled && (l.opacity > 0.001 || l.motion?.["@opacity"]?.on) && findEffect(l.effect));
    if (active.length === 0) return input;
    const { width: w, height: h } = frame;
    this.ping = ensureTarget(gl, this.ping, w, h);
    this.pong = ensureTarget(gl, this.pong, w, h);

    let current = input;
    let flip = false;
    for (const layer of active) {
      const live = this.instance(gl, layer);
      if (!live) continue;
      const def = findEffect(layer.effect)!;
      // Own settings, moved by their motions, then a transition's overrides on top.
      const moved = movedParams(def, layer, withDefaults(def, layer.params), frame.time);
      const over = this.overrides?.get(layer.id);
      const params = over ? { ...moved.params, ...over } : moved.params;
      const opacity = moved.opacity;
      if (opacity <= 0.001) continue;
      const out = flip ? this.pong! : this.ping!;
      flip = !flip;
      const direct = layer.blend === "normal" && opacity >= 0.999;
      const target = direct ? out : (this.scratch = ensureTarget(gl, this.scratch, w, h));
      live.inst.render(
        gl,
        {
          input: current,
          output: target,
          frame,
          dpr,
          temp: (i, tw, th) => (live.temps[i] = ensureTarget(gl, live.temps[i] ?? null, Math.max(1, tw), Math.max(1, th))),
          invalidate: this.invalidate,
        },
        params,
      );
      if (!direct) {
        this.blend ??= new FullscreenPass(gl, BLEND);
        this.blend.draw(
          gl,
          { u_base: current, u_layer: target.texture },
          { u_opacity: Math.max(0, Math.min(1, opacity)), u_mode: Math.max(0, BLENDS.indexOf(layer.blend)) },
          out,
        );
      }
      current = out.texture;
    }
    return current;
  }

  dispose(gl: WebGL2RenderingContext) {
    for (const id of [...this.live.keys()]) this.drop(gl, id);
    for (const t of [this.ping, this.pong, this.scratch]) deleteTarget(gl, t);
    this.ping = this.pong = this.scratch = null;
    this.blend?.dispose(gl);
    this.blend = null;
  }
}
