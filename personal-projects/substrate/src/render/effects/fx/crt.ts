// Scanlines / CRT: horizontal lines, a curved glass screen, an RGB phosphor mask, flicker.
// roll_speed (v0.11) scrolls the lines down the screen, like an old TV (lines per second).
import { num, singlePass } from "../lib/simple";

export default singlePass({
  id: "crt",
  name: "scanlines_crt",
  order: 50,
  params: [
    { key: "line_density", type: "range", min: 100, max: 1200, step: 10, default: 480 },
    { key: "line_strength", type: "range", min: 0, max: 1, step: 0.01, default: 0.45 },
    { key: "curvature", type: "range", min: 0, max: 0.5, step: 0.01, default: 0.08 },
    { key: "rgb_mask", type: "toggle", default: true },
    { key: "flicker", type: "range", min: 0, max: 1, step: 0.01, default: 0.1 },
    { key: "roll_speed", type: "range", min: 0, max: 10, step: 0.05, default: 0 },
  ],
  frag: /* glsl */ `
uniform float u_lines, u_strength, u_curve, u_mask, u_flicker, u_roll;
void main() {
  vec2 uv = v_uv * 2.0 - 1.0;
  uv *= 1.0 + u_curve * dot(uv.yx, uv.yx) * vec2(0.25, 0.35);
  vec2 st = uv * 0.5 + 0.5;
  if (any(lessThan(st, vec2(0.0))) || any(greaterThan(st, vec2(1.0)))) { o = vec4(0.0, 0.0, 0.0, 1.0); return; }
  vec3 c = texture(u_input, st).rgb;
  float s = 0.5 + 0.5 * cos((st.y * u_lines + u_roll) * 6.2831853);
  c *= 1.0 - u_strength * s;
  if (u_mask > 0.5) {
    float m = mod(floor(gl_FragCoord.x / max(u_dpr, 1.0)), 3.0);
    vec3 mask = m < 0.5 ? vec3(1.0, 0.55, 0.55) : m < 1.5 ? vec3(0.55, 1.0, 0.55) : vec3(0.55, 0.55, 1.0);
    c *= mask * 1.25;
  }
  c *= 1.0 - u_flicker * 0.12 * (0.5 + 0.5 * sin(u_time * 110.0)) * hash12(vec2(floor(u_time * 30.0), 1.0));
  // Edge falloff of a curved tube.
  vec2 e = smoothstep(0.0, 0.02 + u_curve * 0.05, st) * smoothstep(0.0, 0.02 + u_curve * 0.05, 1.0 - st);
  o = vec4(c * e.x * e.y, 1.0);
}`,
  uniforms: (p, ctx) => ({
    u_lines: num(p, "line_density"),
    u_strength: num(p, "line_strength"),
    u_curve: num(p, "curvature"),
    u_mask: p.rgb_mask ? 1 : 0,
    u_flicker: num(p, "flicker"),
    // Phase only (fract): the line pattern repeats every line, so time never loses precision.
    u_roll: (ctx.frame.time * num(p, "roll_speed")) % 1,
  }),
  animated: (p) => num(p, "flicker") > 0 || num(p, "roll_speed") > 0,
});
