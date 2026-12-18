// Grain: film noise over the image, still or moving.
import { num, singlePass } from "../lib/simple";

export default singlePass({
  id: "grain",
  name: "grain",
  order: 60,
  params: [
    { key: "amount", type: "range", min: 0, max: 1, step: 0.01, default: 0.12 },
    { key: "size", type: "range", min: 1, max: 6, step: 0.1, default: 1.4, unit: "px" },
    { key: "animated", type: "toggle", default: true },
  ],
  frag: /* glsl */ `
uniform float u_amount, u_size, u_seed;
void main() {
  vec3 c = texture(u_input, v_uv).rgb;
  float n = hash12(floor(gl_FragCoord.xy / u_size) + u_seed * 17.31) - 0.5;
  // Strongest in the mid-tones, like real film.
  float l = luma(c);
  c += n * u_amount * (0.35 + 1.3 * l * (1.0 - l));
  o = vec4(clamp(c, 0.0, 1.0), 1.0);
}`,
  uniforms: (p, ctx) => ({
    u_amount: num(p, "amount"),
    u_size: Math.max(1, num(p, "size") * ctx.dpr),
    u_seed: p.animated ? Math.floor(ctx.frame.time * 24) % 997 : 0,
  }),
  animated: (p) => !!p.animated && num(p, "amount") > 0,
});
