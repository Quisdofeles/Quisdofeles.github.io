// ASCII resolution ramp: the image resolves from huge ASCII cells down to fine ones.
// (As an exit it plays backwards: fine → coarse.)
//
// If the wallpaper's own effect has an ASCII layer, the ramp animates THAT layer's cell size,
// from start_cell down to the wallpaper's own value, so it lands exactly on the wallpaper's
// look (end_cell is not used then). Otherwise it runs its own ASCII pass from start_cell to
// end_cell and fades into the plain image over the last part.
//   start_cell  cell size it starts from (CSS px)
//   end_cell    cell size it ends on, when the wallpaper has no ASCII layer of its own
//   step_mode   smooth: the size glides; stepped: it snaps through a few sizes
import { FullscreenPass, ensureTarget, deleteTarget } from "../../gl";
import { findEffect, withDefaults } from "../../effects/registry";
import type { Params } from "../../effects/types";
import type { RenderTarget } from "../../types";
import { topLayer } from "../animate";
import { num } from "../lib";
import type { TransitionFx } from "../types";

const STEPS = 6;
const MODES = ["smooth", "stepped"] as const;

/** Cell size at progress p: even steps in scale (log space), so every halving takes as long. */
function cellAt(from: number, to: number, p: number, stepped: boolean): number {
  const t = stepped ? (p >= 1 ? 1 : Math.floor(p * STEPS) / STEPS) : p;
  const a = Math.log(Math.max(1, from));
  const b = Math.log(Math.max(1, to));
  return Math.exp(a + (b - a) * t);
}

const MIX = /* glsl */ `#version 300 es
precision highp float; in vec2 v_uv; out vec4 o;
uniform sampler2D u_ascii; uniform sampler2D u_input; uniform float u_k;
void main() {
  vec4 i = texture(u_input, v_uv);
  vec3 a = texture(u_ascii, v_uv).rgb;
  o = vec4(mix(a * i.a, i.rgb, u_k), i.a);
}`;

const COPY = /* glsl */ `#version 300 es
precision highp float; in vec2 v_uv; out vec4 o; uniform sampler2D u_input;
void main() { o = texture(u_input, v_uv); }`;

const asciiRamp: TransitionFx = {
  id: "ascii_ramp",
  name: "ascii_ramp",
  order: 10,
  kind: "resolve",
  duration: 1400,
  params: [
    { key: "start_cell", type: "range", min: 8, max: 240, step: 1, default: 96, unit: "px" },
    { key: "end_cell", type: "range", min: 3, max: 40, step: 1, default: 8, unit: "px" },
    { key: "step_mode", type: "select", options: [...MODES], default: "smooth" },
  ],
  create(gl) {
    const def = findEffect("ascii")!;
    const ascii = def.create(gl);
    const mix = new FullscreenPass(gl, MIX);
    const copy = new FullscreenPass(gl, COPY);
    let out: RenderTarget | null = null;
    const temps: (RenderTarget | null)[] = [];
    const stepped = (p: Params) => p.step_mode === "stepped";

    return {
      animate(own, p, params) {
        const top = topLayer(own, "ascii");
        if (!top) return null;
        const target = num(withDefaults(def, top.params), "cell_size", 8);
        const cs = cellAt(num(params, "start_cell", 96), target, p, stepped(params));
        return new Map([[top.id, { cell_size: cs }]]);
      },
      render(g, ctx, params, ownCarries) {
        if (ownCarries) {
          // The wallpaper's own ASCII layer does the ramp (animate above): pass through.
          copy.draw(g, { u_input: ctx.input }, {}, ctx.output);
          return;
        }
        const cs = cellAt(num(params, "start_cell", 96), num(params, "end_cell", 8), ctx.p, stepped(params));
        out = ensureTarget(g, out, ctx.output.width, ctx.output.height);
        ascii.render(
          g,
          {
            input: ctx.input,
            output: out,
            frame: ctx.frame,
            dpr: ctx.dpr,
            temp: (i, w, h) => (temps[i] = ensureTarget(g, temps[i] ?? null, Math.max(1, w), Math.max(1, h))),
            invalidate: () => {},
          },
          { ...withDefaults(def, {}), cell_size: cs },
        );
        // Hand over to the plain image over the last stretch.
        const k = Math.min(1, Math.max(0, (ctx.p - 0.82) / 0.18));
        mix.draw(g, { u_ascii: out.texture, u_input: ctx.input }, { u_k: k * k * (3 - 2 * k) }, ctx.output);
      },
      dispose(g) {
        ascii.dispose(g);
        mix.dispose(g);
        copy.dispose(g);
        deleteTarget(g, out);
        for (const t of temps) deleteTarget(g, t);
      },
    };
  },
};

export default asciiRamp;
