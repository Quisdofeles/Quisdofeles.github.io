// Matrix: the media as a board of shapes, each lit with its patch of the image.
// (v0.11: led_matrix and pixelate merged into this one; old layers convert on load,
// effects/presets.ts → migrateLayers.)
//
//   shape        circle (LED dots), square (pixels), rounded, triangle (a triangle mesh,
//                point-up and point-down in turn), diamond, hexagon (honeycomb)
//   cell_size    one shape's width (CSS px)
//   gap          space between shapes (share of the cell)
//   led_shading  0 = flat; 1 = brightest in the middle, like a real diode
//   colors       palette size (32 = full colour)
//   glow         light spilling around each shape
//   show_unlit / unlit_brightness   dark shapes still faintly visible
import { num, opt, singlePass } from "../lib/simple";

export const MATRIX_SHAPES = ["circle", "square", "rounded", "triangle", "diamond", "hexagon"] as const;

export default singlePass({
  id: "matrix",
  name: "matrix",
  order: 20,
  params: [
    { key: "shape", type: "select", options: [...MATRIX_SHAPES], default: "circle" },
    { key: "cell_size", type: "range", min: 2, max: 64, step: 1, default: 10, unit: "px" },
    { key: "gap", type: "range", min: 0, max: 0.8, step: 0.01, default: 0.25 },
    { key: "led_shading", type: "range", min: 0, max: 1, step: 0.01, default: 1 },
    { key: "colors", type: "range", min: 2, max: 32, step: 1, default: 32 },
    { key: "glow", type: "range", min: 0, max: 1.5, step: 0.01, default: 0.5 },
    { key: "show_unlit", type: "toggle", default: true },
    { key: "unlit_brightness", type: "range", min: 0, max: 0.4, step: 0.005, default: 0.06, when: (p) => !!p.show_unlit },
  ],
  frag: /* glsl */ `
uniform float u_size, u_shape, u_gap, u_shade, u_levels, u_glow, u_unlit;
// Average colour around a point (4 taps, r apart).
vec3 around(vec2 c, float r) {
  vec3 s = texture(u_input, (c + vec2(-r, -r)) / u_res).rgb;
  s += texture(u_input, (c + vec2(r, -r)) / u_res).rgb;
  s += texture(u_input, (c + vec2(-r, r)) / u_res).rgb;
  s += texture(u_input, (c + vec2(r, r)) / u_res).rgb;
  return s * 0.25;
}
float sdBox(vec2 p, float h) { vec2 q = abs(p) - h; return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0); }
// Hexagon with flat top and bottom, r = distance to them (inradius).
float sdHex(vec2 p, float r) {
  const vec3 k = vec3(-0.866025404, 0.5, 0.577350269);
  p = abs(p);
  p -= 2.0 * min(dot(k.xy, p), 0.0) * k.xy;
  p -= vec2(clamp(p.x, -k.z * r, k.z * r), r);
  return length(p) * sign(p.y);
}
// Equilateral triangle, point up, centred on its centroid, r = half the side.
float sdTri(vec2 p, float r) {
  const float k = 1.7320508;
  p.x = abs(p.x) - r;
  p.y = p.y + r / k;
  if (p.x + k * p.y > 0.0) p = vec2(p.x - k * p.y, -k * p.x - p.y) / 2.0;
  p.x -= clamp(p.x, -2.0 * r, 0.0);
  return -length(p) * sign(p.y);
}
void main() {
  vec2 px = v_uv * u_res;
  float s = u_size;
  float half_ = 0.5 * s * (1.0 - u_gap);
  vec2 center;
  float d;
  if (u_shape < 2.5) {                       // circle, square, rounded: a square grid
    center = (floor(px / s) + 0.5) * s;
    vec2 p = px - center;
    if (u_shape < 0.5) d = length(p) - half_;
    else if (u_shape < 1.5) d = sdBox(p, half_);
    else { float r = half_ * 0.45; d = sdBox(p, half_ - r) - r; }
  } else if (u_shape < 3.5) {                // triangle mesh: rows of up/down, odd rows shifted half
    float h = s * 0.8660254;
    float row = floor(px.y / h);
    float shift = mod(row, 2.0) * 0.5;
    float u = px.x / s - shift;
    float v = px.y / h - row;
    float k = floor(u);
    bool up = abs(u - k - 0.5) <= (1.0 - v) * 0.5;
    vec2 c = up ? vec2(k + 0.5, row + 1.0 / 3.0) : vec2(floor(u + 0.5), row + 2.0 / 3.0);
    center = vec2((c.x + shift) * s, c.y * h);
    vec2 p = px - center;
    if (!up) p.y = -p.y;
    d = sdTri(p, half_);
  } else if (u_shape < 4.5) {                // diamond: a square grid turned 45°
    const float r2 = 0.70710678;
    float side = s * r2;
    vec2 q = vec2(px.x + px.y, px.y - px.x) * r2;
    vec2 cq = (floor(q / side) + 0.5) * side;
    center = vec2(cq.x - cq.y, cq.x + cq.y) * r2;
    d = sdBox(q - cq, 0.5 * side * (1.0 - u_gap));
  } else {                                   // hexagon: honeycomb, rows half a cell apart
    vec2 r = vec2(s, s * 1.7320508);
    vec2 a = mod(px, r) - r * 0.5;
    vec2 b = mod(px - r * 0.5, r) - r * 0.5;
    vec2 g = dot(a, a) < dot(b, b) ? a : b;
    center = px - g;
    d = sdHex(g.yx, half_);
  }
  vec3 c = quantize(around(center, s * 0.22), u_levels);
  float inside = 1.0 - smoothstep(-0.8, 0.8, d);
  // LED shading: brightest in the middle, 25% dimmer at the rim.
  float core = mix(1.0 - 0.25 * u_shade, 1.0, clamp(-d / max(half_, 0.001), 0.0, 1.0));
  vec3 lit = max(c * core, vec3(u_unlit));
  float halo = u_glow * exp(-max(d, 0.0) / max(s * 0.2, 1.0)) * (1.0 - inside);
  o = vec4(lit * inside + c * halo, 1.0);
}`,
  uniforms: (p, ctx) => ({
    u_size: Math.max(2, num(p, "cell_size")) * ctx.dpr,
    u_shape: opt(p, "shape", MATRIX_SHAPES),
    u_gap: num(p, "gap"),
    u_shade: num(p, "led_shading"),
    u_levels: num(p, "colors") >= 32 ? 0 : num(p, "colors"),
    u_glow: num(p, "glow"),
    u_unlit: p.show_unlit ? num(p, "unlit_brightness") : 0,
  }),
});
