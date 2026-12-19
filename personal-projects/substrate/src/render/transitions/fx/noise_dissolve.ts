// Noise dissolve: pixels (small scale) or blobs (large scale) blink in by a noise pattern.
//   noise_scale    size of the pattern, CSS px (1 = single pixels)
//   edge_softness  0 = each spot snaps on, higher = spots fade in over a soft edge
import { shaderFx, num } from "../lib";

export default shaderFx({
  id: "noise_dissolve",
  name: "noise_dissolve",
  order: 30,
  kind: "reveal",
  duration: 1200,
  params: [
    { key: "noise_scale", type: "range", min: 1, max: 200, step: 1, default: 24, unit: "px" },
    { key: "edge_softness", type: "range", min: 0, max: 0.5, step: 0.01, default: 0.08 },
  ],
  frag: /* glsl */ `
uniform float u_scale;
uniform float u_soft;
void main() {
  vec2 px = v_uv * u_res / (u_scale * u_dpr);
  // Below ~2px a pure hash per pixel reads better than smooth noise.
  // (fbm bunches around 0.5: stretched so the covered share keeps pace with p.)
  float n = u_scale < 2.0 ? hash12(floor(px)) : clamp((fbm(px) - 0.5) * 2.6 + 0.5, 0.0, 1.0);
  // Spread so every spot is fully off at p = 0 and fully on at p = 1, whatever the softness.
  float edge = u_p * (1.0 + 2.0 * u_soft) - u_soft;
  float vis = u_soft < 0.001 ? step(n, edge) : smoothstep(n - u_soft, n + u_soft, edge);
  o = texture(u_input, v_uv) * clamp(vis, 0.0, 1.0);
}`,
  uniforms: (p) => ({ u_scale: Math.max(1, num(p, "noise_scale", 24)), u_soft: num(p, "edge_softness", 0.08) }),
});
