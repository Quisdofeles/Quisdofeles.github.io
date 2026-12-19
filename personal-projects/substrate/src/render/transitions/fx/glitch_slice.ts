// Glitch slice: the image arrives in horizontal slices that tear sideways, with an RGB split,
// and lock into place as the transition ends.
//   intensity     how far slices tear and colours split
//   slice_count   how many slices across the height
import { shaderFx, num } from "../lib";

export default shaderFx({
  id: "glitch_slice",
  name: "glitch_slice",
  order: 20,
  kind: "reveal",
  duration: 700,
  params: [
    { key: "intensity", type: "range", min: 0, max: 1, step: 0.01, default: 0.6 },
    { key: "slice_count", type: "range", min: 2, max: 96, step: 1, default: 24 },
  ],
  frag: /* glsl */ `
uniform float u_int;
uniform float u_count;
void main() {
  float slice = floor((1.0 - v_uv.y) * u_count);
  // Each slice appears at its own moment; all are in before the end.
  float at = hash11(slice * 7.13 + 1.0) * 0.75;
  float on = step(at, u_p * 1.0001);
  // Tearing: jumps a few times a second, shrinks as the transition settles.
  float tick = floor(u_time * 24.0);
  float left = 1.0 - u_p;
  float jitter = (hash12(vec2(slice, tick)) - 0.5) * 2.0;
  float shift = jitter * u_int * 0.18 * left * left;
  // Occasional slices flicker off while it settles.
  float flick = step(0.12 * u_int * left, hash12(vec2(slice * 3.1, tick + 9.0)));
  vec2 uv = vec2(v_uv.x + shift, v_uv.y);
  float split = u_int * 0.012 * left;
  vec4 c = texture(u_input, uv);
  vec4 r = texture(u_input, uv + vec2(split, 0.0));
  vec4 b = texture(u_input, uv - vec2(split, 0.0));
  vec4 col = vec4(r.r, c.g, b.b, max(c.a, max(r.a, b.a)));
  // Outside the image (torn past the edge): nothing.
  float inside = step(0.0, uv.x) * step(uv.x, 1.0);
  o = col * on * flick * inside;
}`,
  uniforms: (p) => ({ u_int: num(p, "intensity", 0.6), u_count: Math.round(num(p, "slice_count", 24)) }),
});
