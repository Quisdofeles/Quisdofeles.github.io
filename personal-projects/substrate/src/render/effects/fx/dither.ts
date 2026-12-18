// Dither: few colours, ordered (Bayer) or noise patterns, like old screens and printers.
import { num, opt, singlePass } from "../lib/simple";

const PATTERNS = ["bayer_2", "bayer_4", "bayer_8", "blue_noise"] as const;

export default singlePass({
  id: "dither",
  name: "dither",
  order: 40,
  params: [
    { key: "pattern", type: "select", options: [...PATTERNS], default: "bayer_4" },
    { key: "scale", type: "range", min: 1, max: 8, step: 1, default: 2, unit: "px" },
    { key: "colors", type: "range", min: 2, max: 16, step: 1, default: 4 },
    { key: "monochrome", type: "toggle", default: false },
  ],
  frag: /* glsl */ `
uniform float u_pattern, u_scale, u_levels, u_mono;
float bayer2(vec2 a) { a = floor(a); return fract(a.x / 2.0 + a.y * a.y * 0.75); }
float bayer4(vec2 a) { return bayer2(0.5 * a) * 0.25 + bayer2(a); }
float bayer8(vec2 a) { return bayer4(0.5 * a) * 0.25 + bayer2(a); }
// Interleaved gradient noise: an even, blue-noise-like spread with no texture needed.
float ign(vec2 a) { return fract(52.9829189 * fract(dot(floor(a), vec2(0.06711056, 0.00583715)))); }
void main() {
  vec2 px = floor(v_uv * u_res / u_scale);
  vec3 c = texture(u_input, (px + 0.5) * u_scale / u_res).rgb;
  if (u_mono > 0.5) c = vec3(luma(c));
  float t = u_pattern < 0.5 ? bayer2(px) : u_pattern < 1.5 ? bayer4(px) : u_pattern < 2.5 ? bayer8(px) : ign(px);
  float n = max(u_levels - 1.0, 1.0);
  c = floor(c * n + t) / n;
  o = vec4(clamp(c, 0.0, 1.0), 1.0);
}`,
  uniforms: (p, ctx) => ({
    u_pattern: opt(p, "pattern", PATTERNS),
    u_scale: Math.max(1, num(p, "scale")) * ctx.dpr,
    u_levels: num(p, "colors"),
    u_mono: p.monochrome ? 1 : 0,
  }),
});
