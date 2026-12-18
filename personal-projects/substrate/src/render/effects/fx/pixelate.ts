// Pixelate: big flat blocks (square, round or rounded), with gaps, a small palette and glow.
import { num, opt, singlePass } from "../lib/simple";

const SHAPES = ["square", "circle", "rounded"] as const;

export default singlePass({
  id: "pixelate",
  name: "pixelate",
  order: 20,
  params: [
    { key: "block_size", type: "range", min: 2, max: 64, step: 1, default: 10, unit: "px" },
    { key: "shape", type: "select", options: [...SHAPES], default: "square" },
    { key: "gap", type: "range", min: 0, max: 0.6, step: 0.01, default: 0 },
    { key: "colors", type: "range", min: 2, max: 32, step: 1, default: 32 },
    { key: "glow", type: "range", min: 0, max: 1, step: 0.01, default: 0 },
  ],
  frag: /* glsl */ `
uniform float u_size, u_shape, u_gap, u_levels, u_glow;
void main() {
  vec2 px = v_uv * u_res;
  vec2 cell = floor(px / u_size);
  vec3 c = quantize(cellColor(cell, vec2(u_size)), u_levels);
  vec2 p = (fract(px / u_size) - 0.5) * u_size;        // px from the block centre
  float half_ = 0.5 * u_size * (1.0 - u_gap);
  float d;
  if (u_shape < 0.5) { vec2 q = abs(p) - half_; d = max(q.x, q.y); }
  else if (u_shape < 1.5) d = length(p) - half_;
  else { float r = half_ * 0.45; vec2 q = abs(p) - (half_ - r); d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r; }
  float inside = 1.0 - smoothstep(-0.75, 0.75, d);
  float halo = u_glow * exp(-max(d, 0.0) / max(u_size * 0.22, 1.0));
  o = vec4(c * max(inside, halo), 1.0);
}`,
  uniforms: (p, ctx) => ({
    u_size: Math.max(1, num(p, "block_size")) * ctx.dpr,
    u_shape: opt(p, "shape", SHAPES),
    u_gap: num(p, "gap"),
    u_levels: num(p, "colors") >= 32 ? 0 : num(p, "colors"),
    u_glow: num(p, "glow"),
  }),
});
