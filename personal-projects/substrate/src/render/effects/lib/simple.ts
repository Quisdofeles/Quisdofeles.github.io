// Helpers for writing effects. Most effects are one fragment shader: use `singlePass`.
//
//   export default singlePass({
//     id: "my_fx", name: "my_fx", order: 50,
//     params: [{ key: "amount", type: "range", min: 0, max: 1, step: 0.01, default: 0.5 }],
//     frag: `... uniform float u_amount; void main() { o = ...; }`,
//     uniforms: (p) => ({ u_amount: p.amount as number }),
//   });
//
// Every shader gets HEADER: v_uv, output `o`, u_input (the layer below), u_res (output size
// in device px), u_time (seconds), u_dpr, plus the helper functions below.
import { FullscreenPass } from "../../gl";
import type { EffectContext, EffectDef, ParamDef, Params } from "../types";

export const HEADER = /* glsl */ `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 o;
uniform sampler2D u_input;
uniform vec2 u_res;
uniform float u_time;
uniform float u_dpr;
float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
float hash12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
vec3 quantize(vec3 c, float levels) { return levels >= 1.5 ? floor(c * (levels - 1.0) + 0.5) / (levels - 1.0) : c; }
/** Average colour of a cell (4 taps), cell given in device px. */
vec3 cellColor(vec2 cell, vec2 size) {
  vec2 base = cell * size;
  vec3 c = vec3(0.0);
  c += texture(u_input, (base + size * vec2(0.25, 0.25)) / u_res).rgb;
  c += texture(u_input, (base + size * vec2(0.75, 0.25)) / u_res).rgb;
  c += texture(u_input, (base + size * vec2(0.25, 0.75)) / u_res).rgb;
  c += texture(u_input, (base + size * vec2(0.75, 0.75)) / u_res).rgb;
  return c * 0.25;
}
`;

type Uniform = number | boolean | number[];

export const hexToRgb = (hex: string): [number, number, number] => {
  const n = parseInt(String(hex).replace("#", ""), 16) || 0;
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
};

export function singlePass(opts: {
  id: string;
  name: string;
  order: number;
  params: ParamDef[];
  /** Fragment shader body; HEADER is prepended. */
  frag: string;
  uniforms(p: Params, ctx: EffectContext): Record<string, Uniform>;
  animated?(p: Params): boolean;
}): EffectDef {
  return {
    id: opts.id,
    name: opts.name,
    order: opts.order,
    params: opts.params,
    create(gl) {
      const pass = new FullscreenPass(gl, HEADER + opts.frag);
      return {
        animated: opts.animated,
        render(g, ctx, p) {
          pass.draw(
            g,
            { u_input: ctx.input },
            {
              u_res: [ctx.output.width, ctx.output.height],
              u_time: ctx.frame.time,
              u_dpr: ctx.dpr,
              ...opts.uniforms(p, ctx),
            },
            ctx.output,
          );
        },
        dispose: (g) => pass.dispose(g),
      };
    },
  };
}

/** Index of a select option (shaders take options as numbers). */
export const opt = (p: Params, key: string, options: readonly string[]) => Math.max(0, options.indexOf(String(p[key])));
export const num = (p: Params, key: string) => Number(p[key]) || 0;
