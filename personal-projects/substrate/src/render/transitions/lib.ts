// Helpers for writing transitions. Most are one fragment shader: use `shaderFx`.
//
// Every shader gets HEADER: v_uv, output `o`, u_input (the image so far, premultiplied RGBA),
// u_res (output size, device px), u_p (progress, eased: 0 hidden → 1 shown), u_lin (progress
// before easing), u_time (seconds since the layer started), u_dpr, u_exit (1 = playing as an
// exit, backwards), and hash/noise helpers.
// A reveal multiplies the whole input (rgb AND alpha) by how visible each pixel is.
import { FullscreenPass } from "../gl";
import type { ParamDef, Params } from "../effects/types";
import type { TransitionFx } from "./types";

export const HEADER = /* glsl */ `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 o;
uniform sampler2D u_input;
uniform vec2 u_res;
uniform float u_p;
uniform float u_lin;
uniform float u_time;
uniform float u_dpr;
uniform float u_exit;
float hash11(float p) { p = fract(p * 0.1031); p *= p + 33.33; p *= p + p; return fract(p); }
float hash12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1, 0)), u.x), mix(hash12(i + vec2(0, 1)), hash12(i + vec2(1, 1)), u.x), u.y);
}
float fbm(vec2 p) { float v = 0.0, a = 0.5; for (int i = 0; i < 4; i++) { v += a * vnoise(p); p *= 2.03; a *= 0.5; } return v / 0.9375; }
`;

export const num = (p: Params, k: string, d = 0) => (typeof p[k] === "number" ? (p[k] as number) : d);
export const opt = (p: Params, k: string, list: readonly string[]) => Math.max(0, list.indexOf(String(p[k])));

type Uniform = number | boolean | number[];

export function shaderFx(def: {
  id: string;
  name: string;
  order: number;
  kind: "reveal" | "resolve";
  duration: number;
  instant?: boolean;
  params: ParamDef[];
  frag: string;
  uniforms?: (p: Params) => Record<string, Uniform>;
}): TransitionFx {
  return {
    id: def.id,
    name: def.name,
    order: def.order,
    kind: def.kind,
    duration: def.duration,
    instant: def.instant,
    params: def.params,
    create(gl) {
      const pass = new FullscreenPass(gl, HEADER + def.frag);
      return {
        render(g, ctx, p) {
          pass.draw(
            g,
            { u_input: ctx.input },
            {
              u_res: [ctx.output.width, ctx.output.height],
              u_p: ctx.p,
              u_lin: ctx.linear,
              u_time: ctx.elapsed / 1000,
              u_dpr: ctx.dpr,
              u_exit: ctx.exit ? 1 : 0,
              ...(def.uniforms?.(p) ?? {}),
            },
            ctx.output,
          );
        },
        dispose: (g) => pass.dispose(g),
      };
    },
  };
}
