// Vignette: darker edges, focus in the middle.
import { num, singlePass } from "../lib/simple";

export default singlePass({
  id: "vignette",
  name: "vignette",
  order: 100,
  params: [
    { key: "amount", type: "range", min: 0, max: 1, step: 0.01, default: 0.5 },
    { key: "size", type: "range", min: 0.1, max: 1.5, step: 0.01, default: 0.75 },
    { key: "softness", type: "range", min: 0.01, max: 1, step: 0.01, default: 0.45 },
  ],
  frag: /* glsl */ `
uniform float u_amount, u_size, u_soft;
void main() {
  vec3 c = texture(u_input, v_uv).rgb;
  float d = length((v_uv - 0.5) * 2.0) / 1.41421356; // 0 centre, 1 corners
  float v = 1.0 - smoothstep(u_size - u_soft, u_size, d);
  o = vec4(c * mix(1.0, v, u_amount), 1.0);
}`,
  uniforms: (p) => ({ u_amount: num(p, "amount"), u_size: num(p, "size"), u_soft: num(p, "softness") }),
});
