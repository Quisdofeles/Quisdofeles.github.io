// Scan wipe: a hard bright scanline sweeps across; behind it the image is there, ahead of it
// it isn't. As an exit the line sweeps back and hides it.
//   direction   which way the line travels
//   line_glow   how much the line glows (0 = a plain hard edge)
import { shaderFx, num, opt } from "../lib";

const DIRECTIONS = ["left_to_right", "right_to_left", "top_to_bottom", "bottom_to_top"] as const;

export default shaderFx({
  id: "scan_wipe",
  name: "scan_wipe",
  order: 40,
  kind: "reveal",
  duration: 900,
  params: [
    { key: "direction", type: "select", options: [...DIRECTIONS], default: "top_to_bottom" },
    { key: "line_glow", type: "range", min: 0, max: 1, step: 0.01, default: 0.6 },
  ],
  frag: /* glsl */ `
uniform float u_dir;
uniform float u_glow;
void main() {
  // Position along the sweep, 0 → 1 (uv.y runs bottom → top in GL).
  float s = u_dir < 0.5 ? v_uv.x : u_dir < 1.5 ? 1.0 - v_uv.x : u_dir < 2.5 ? 1.0 - v_uv.y : v_uv.y;
  float len = u_dir < 1.5 ? u_res.x : u_res.y;
  float px = 1.0 / len;
  // The line starts just before the edge and ends just past it, so p = 0 / 1 are clean.
  float line = mix(-4.0 * px, 1.0 + 4.0 * px, u_p);
  float d = (line - s) * len / u_dpr;          // CSS px behind the line (negative = ahead)
  float shown = step(0.0, d);
  vec4 c = texture(u_input, v_uv) * shown;
  // The scanline: a 2px core plus a glow that trails behind it.
  float core = 1.0 - smoothstep(0.0, 2.0, abs(d));
  float trail = u_glow * exp(-max(d, 0.0) / 28.0) * shown * 0.35;
  float halo = u_glow * exp(-abs(d) / 6.0) * 0.6;
  float moving = step(0.0005, u_p) * step(u_p, 0.9995);
  float light = (core + halo) * moving;
  vec3 rgb = c.rgb + c.rgb * trail * moving + vec3(light);
  o = vec4(min(rgb, 1.0), max(c.a, min(light, 1.0)));
}`,
  uniforms: (p) => ({ u_dir: opt(p, "direction", DIRECTIONS), u_glow: num(p, "line_glow", 0.6) }),
});
