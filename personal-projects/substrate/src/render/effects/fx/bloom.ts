// Bloom / glow: bright parts bleed light into their surroundings.
// Four passes: keep what's above the threshold (half size), blur across, blur down, add back.
import { FullscreenPass } from "../../gl";
import { HEADER, num } from "../lib/simple";
import type { EffectDef } from "../types";

const EXTRACT = HEADER + /* glsl */ `
uniform float u_thresh;
void main() {
  vec3 c = texture(u_input, v_uv).rgb;
  float l = luma(c);
  o = vec4(c * smoothstep(u_thresh, u_thresh + 0.25, l), 1.0);
}`;
const BLUR = HEADER + /* glsl */ `
uniform vec2 u_dir;
void main() {
  // 9 taps, Gaussian weights, spread by u_dir (in uv units).
  vec3 c = texture(u_input, v_uv).rgb * 0.2270270270;
  c += texture(u_input, v_uv + u_dir * 1.3846153846).rgb * 0.3162162162;
  c += texture(u_input, v_uv - u_dir * 1.3846153846).rgb * 0.3162162162;
  c += texture(u_input, v_uv + u_dir * 3.2307692308).rgb * 0.0702702703;
  c += texture(u_input, v_uv - u_dir * 3.2307692308).rgb * 0.0702702703;
  o = vec4(c, 1.0);
}`;
const COMBINE = HEADER + /* glsl */ `
uniform sampler2D u_bloom;
uniform float u_intensity;
void main() {
  vec3 c = texture(u_input, v_uv).rgb;
  vec3 b = texture(u_bloom, v_uv).rgb;
  o = vec4(c + b * u_intensity, 1.0);
}`;

const bloom: EffectDef = {
  id: "bloom",
  name: "bloom_glow",
  order: 70,
  params: [
    { key: "threshold", type: "range", min: 0, max: 1, step: 0.01, default: 0.6 },
    { key: "intensity", type: "range", min: 0, max: 3, step: 0.01, default: 0.8 },
    { key: "radius", type: "range", min: 1, max: 40, step: 0.5, default: 8, unit: "px" },
  ],
  create(gl) {
    const extract = new FullscreenPass(gl, EXTRACT);
    const blur = new FullscreenPass(gl, BLUR);
    const combine = new FullscreenPass(gl, COMBINE);
    return {
      render(g, ctx, p) {
        const w = Math.ceil(ctx.output.width / 2);
        const h = Math.ceil(ctx.output.height / 2);
        const a = ctx.temp(0, w, h);
        const b = ctx.temp(1, w, h);
        extract.draw(g, { u_input: ctx.input }, { u_thresh: num(p, "threshold") }, a);
        // Radius in CSS px; the blur runs at half size, and each tap pair reaches ~3.2 steps.
        const step = (num(p, "radius") * ctx.dpr) / 2 / 3.2;
        for (let i = 0; i < 2; i++) {
          const s = step * (i === 0 ? 1 : 0.5);
          blur.draw(g, { u_input: a.texture }, { u_dir: [s / w, 0] }, b);
          blur.draw(g, { u_input: b.texture }, { u_dir: [0, s / h] }, a);
        }
        combine.draw(g, { u_input: ctx.input, u_bloom: a.texture }, { u_intensity: num(p, "intensity") }, ctx.output);
      },
      dispose(g) {
        extract.dispose(g);
        blur.dispose(g);
        combine.dispose(g);
      },
    };
  },
};

export default bloom;
