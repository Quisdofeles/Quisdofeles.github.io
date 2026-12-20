// Plays one transition preset over one wallpaper, at a given time in its timeline.
//
//   overrides(own, t)  → the wallpaper's own effect settings for this frame (call before the
//                        wallpaper renders), from layers that animate them
//   apply(image, t)    → the image through every layer that's running, premultiplied RGBA
//
// Time runs the entrance way (0 → total). An exit passes `reverse`: the same preset backwards.
//
// Where each layer is in its life:
//   before its start  reveal: not applied yet;  resolve: holds its starting state
//   running           p = eased progress
//   after its end     not applied (p = 1 is "fully shown, as it is")
import { FullscreenPass, deleteTarget, ensureTarget } from "../gl";
import type { Layer, Params } from "../effects/types";
import type { FrameInfo, RenderTarget } from "../types";
import { findEffect, withDefaults } from "../effects/registry";
import { ease, lerpValue, topLayer } from "./animate";
import { findFx, fxParams, timeline } from "./registry";
import type { TransitionInstance, TransitionLayer, TransitionPreset } from "./types";

const FADE = /* glsl */ `#version 300 es
precision highp float; in vec2 v_uv; out vec4 o; uniform sampler2D u_input; uniform float u_k;
void main() { o = texture(u_input, v_uv) * u_k; }`;

/** Longest automatic fade from black for presets that don't reveal by themselves. */
const AUTO_FADE_MS = 250;

interface Span {
  layer: TransitionLayer;
  start: number;
  end: number;
  kind: "reveal" | "resolve";
}

export class PresetPlayer {
  readonly total: number;
  private spans: Span[];
  private live = new Map<string, TransitionInstance>();
  private ping: RenderTarget | null = null;
  private pong: RenderTarget | null = null;
  private fade: FullscreenPass;
  /** Layers whose look is carried by the wallpaper's own effect this frame. */
  private carried = new Set<string>();
  /** No reveal among the first layers: fade up from black automatically. */
  private autoFade: number;

  constructor(gl: WebGL2RenderingContext, readonly preset: TransitionPreset) {
    const t = timeline(preset);
    this.total = t.total;
    this.spans = t.spans.map((s) => ({ ...s, kind: findFx(s.layer.fx)!.kind }));
    for (const s of this.spans) {
      try {
        this.live.set(s.layer.id, findFx(s.layer.fx)!.create(gl));
      } catch (err) {
        console.error(`[substrate] transition ${s.layer.fx} failed to start`, err);
      }
    }
    this.fade = new FullscreenPass(gl, FADE);
    const firsts = this.spans.filter((s) => s.start === 0);
    this.autoFade = this.total > 0 && !firsts.some((s) => s.kind === "reveal") ? Math.min(AUTO_FADE_MS, this.total * 0.25) : 0;
  }

  /** Progress of a layer at time t: null = not applied. */
  private progress(s: Span, t: number): { p: number; lin: number } | null {
    if (t >= s.end && t >= s.start) return null; // done (instant layers are done at once)
    if (t < s.start) return s.kind === "resolve" ? { p: 0, lin: 0 } : null;
    const lin = (t - s.start) / Math.max(1, s.end - s.start);
    return { p: ease(s.layer.easing, lin), lin };
  }

  private at(t: number, reverse: boolean) {
    return Math.max(0, Math.min(this.total, reverse ? this.total - t : t));
  }

  /** The wallpaper's own effect settings for this frame (null = none animated). */
  overrides(own: Layer[], time: number, reverse = false): Map<string, Params> | null {
    const t = this.at(time, reverse);
    this.carried.clear();
    let out: Map<string, Params> | null = null;
    for (const s of this.spans) {
      // Effect settings the layer moves: held at `from` until it starts, done when it ends.
      if (s.layer.animate?.length && t < s.end) {
        const p = t < s.start ? 0 : ease(s.layer.easing, (t - s.start) / Math.max(1, s.end - s.start));
        for (const a of s.layer.animate) {
          const target = topLayer(own, a.effect);
          const def = target && findEffect(a.effect);
          if (!target || !def) continue;
          const to = withDefaults(def, target.params)[a.key];
          if (to === undefined) continue;
          out ??= new Map();
          out.set(target.id, { ...(out.get(target.id) ?? {}), [a.key]: lerpValue(a.from, to, p) });
        }
      }
      const inst = this.live.get(s.layer.id);
      const fx = findFx(s.layer.fx);
      if (!inst?.animate || !fx) continue;
      const pr = this.progress(s, t);
      if (!pr) continue;
      const m = inst.animate(own, pr.p, fxParams(fx, s.layer.params));
      if (!m) continue;
      this.carried.add(s.layer.id);
      out ??= new Map();
      for (const [id, p] of m) out.set(id, { ...(out.get(id) ?? {}), ...p });
    }
    return out;
  }

  /** The image through every running layer. */
  apply(gl: WebGL2RenderingContext, input: WebGLTexture, time: number, frame: FrameInfo, dpr: number, reverse = false): WebGLTexture {
    const t = this.at(time, reverse);
    let current = input;
    let flip = false;
    const target = () => {
      const { width: w, height: h } = frame;
      this.ping = ensureTarget(gl, this.ping, w, h);
      this.pong = ensureTarget(gl, this.pong, w, h);
      flip = !flip;
      return flip ? this.ping : this.pong;
    };
    for (const s of this.spans) {
      const inst = this.live.get(s.layer.id);
      const fx = findFx(s.layer.fx);
      const pr = this.progress(s, t);
      if (!inst || !fx || !pr) continue;
      const out = target();
      inst.render(
        gl,
        { input: current, output: out, p: pr.p, linear: pr.lin, frame, dpr, elapsed: Math.max(0, t - s.start), exit: reverse },
        fxParams(fx, s.layer.params),
        this.carried.has(s.layer.id),
      );
      current = out.texture;
    }
    if (this.autoFade > 0 && t < this.autoFade) {
      const out = target();
      const k = t / this.autoFade;
      this.fade.draw(gl, { u_input: current }, { u_k: k * k * (3 - 2 * k) }, out);
      current = out.texture;
    }
    return current;
  }

  dispose(gl: WebGL2RenderingContext) {
    for (const inst of this.live.values()) inst.dispose(gl);
    this.live.clear();
    deleteTarget(gl, this.ping);
    deleteTarget(gl, this.pong);
    this.fade.dispose(gl);
  }
}
