// LED dot matrix: round lights on a dark board, each showing its patch of the media.
import { num, singlePass } from "../lib/simple";

export default singlePass({
  id: "led",
  name: "led_matrix",
  order: 30,
  params: [
    { key: "dot_size", type: "range", min: 2, max: 40, step: 1, default: 8, unit: "px" },
    { key: "spacing", type: "range", min: 0, max: 0.8, step: 0.01, default: 0.25 },
    { key: "glow", type: "range", min: 0, max: 1.5, step: 0.01, default: 0.5 },
    { key: "show_unlit", type: "toggle", default: true },
    { key: "unlit_brightness", type: "range", min: 0, max: 0.4, step: 0.005, default: 0.06, when: (p) => !!p.show_unlit },
  ],
  frag: /* glsl */ `
uniform float u_pitch, u_spacing, u_glow, u_unlit;
void main() {
  vec2 px = v_uv * u_res;
  vec2 cell = floor(px / u_pitch);
  vec3 c = cellColor(cell, vec2(u_pitch));
  vec2 p = (fract(px / u_pitch) - 0.5) * u_pitch;
  float r = 0.5 * u_pitch * (1.0 - u_spacing);
  float d = length(p) - r;
  float dot_ = 1.0 - smoothstep(-0.8, 0.8, d);
  // A lit LED is brightest in the middle, like a real diode.
  float core = mix(0.75, 1.0, 1.0 - clamp(length(p) / max(r, 0.001), 0.0, 1.0));
  vec3 lit = max(c * core, vec3(u_unlit));
  float halo = u_glow * exp(-max(d, 0.0) / max(u_pitch * 0.18, 1.0)) * (1.0 - dot_);
  o = vec4(lit * dot_ + c * halo, 1.0);
}`,
  uniforms: (p, ctx) => ({
    u_pitch: Math.max(2, num(p, "dot_size")) * ctx.dpr,
    u_spacing: num(p, "spacing"),
    u_glow: num(p, "glow"),
    u_unlit: p.show_unlit ? num(p, "unlit_brightness") : 0,
  }),
});
