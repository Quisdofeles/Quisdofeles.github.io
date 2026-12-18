// Chromatic aberration: red and blue pulled apart, along a direction or out from the centre.
import { num, opt, singlePass } from "../lib/simple";

const MODES = ["linear", "radial"] as const;

export default singlePass({
  id: "chromatic",
  name: "chromatic_aberration",
  order: 80,
  params: [
    { key: "amount", type: "range", min: 0, max: 30, step: 0.1, default: 3, unit: "px" },
    { key: "mode", type: "select", options: [...MODES], default: "linear" },
    { key: "direction", type: "range", min: 0, max: 360, step: 1, default: 0, unit: "°", when: (p) => p.mode !== "radial" },
  ],
  frag: /* glsl */ `
uniform float u_amount, u_mode, u_angle;
void main() {
  vec2 dir = u_mode < 0.5 ? vec2(cos(u_angle), sin(u_angle)) : (v_uv - 0.5) * 2.0;
  vec2 off = dir * u_amount / u_res;
  float r = texture(u_input, v_uv + off).r;
  float g = texture(u_input, v_uv).g;
  float b = texture(u_input, v_uv - off).b;
  o = vec4(r, g, b, 1.0);
}`,
  uniforms: (p, ctx) => ({
    u_amount: num(p, "amount") * ctx.dpr,
    u_mode: opt(p, "mode", MODES),
    u_angle: (num(p, "direction") * Math.PI) / 180,
  }),
});
