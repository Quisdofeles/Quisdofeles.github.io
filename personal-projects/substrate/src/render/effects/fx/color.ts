// Color: the basic grade. Brightness, contrast, saturation, grayscale, posterize, tint.
import { hexToRgb, num, singlePass } from "../lib/simple";

export default singlePass({
  id: "color",
  name: "color",
  order: 90,
  params: [
    { key: "brightness", type: "range", min: -1, max: 1, step: 0.01, default: 0 },
    { key: "contrast", type: "range", min: 0, max: 3, step: 0.01, default: 1 },
    { key: "saturation", type: "range", min: 0, max: 3, step: 0.01, default: 1 },
    { key: "grayscale", type: "range", min: 0, max: 1, step: 0.01, default: 0 },
    { key: "posterize", type: "range", min: 0, max: 32, step: 1, default: 0 },
    { key: "tint", type: "color", default: "#ffffff" },
    { key: "tint_amount", type: "range", min: 0, max: 1, step: 0.01, default: 0 },
  ],
  frag: /* glsl */ `
uniform float u_bright, u_contrast, u_sat, u_gray, u_levels, u_tintAmount;
uniform vec3 u_tint;
void main() {
  vec3 c = texture(u_input, v_uv).rgb;
  c = (c - 0.5) * u_contrast + 0.5 + u_bright;
  float l = luma(c);
  c = mix(vec3(l), c, u_sat);
  c = mix(c, vec3(luma(c)), u_gray);
  c = clamp(c, 0.0, 1.0);
  c = quantize(c, u_levels);
  c = mix(c, c * u_tint, u_tintAmount);
  o = vec4(c, 1.0);
}`,
  uniforms: (p) => ({
    u_bright: num(p, "brightness"),
    u_contrast: num(p, "contrast"),
    u_sat: num(p, "saturation"),
    u_gray: num(p, "grayscale"),
    u_levels: num(p, "posterize") >= 2 ? num(p, "posterize") : 0,
    u_tint: hexToRgb(String(p.tint)),
    u_tintAmount: num(p, "tint_amount"),
  }),
});
