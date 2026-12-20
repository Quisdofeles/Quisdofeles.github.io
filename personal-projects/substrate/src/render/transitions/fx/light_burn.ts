// Light burn (v0.15, user asked).
//   Exit: the brightest colours bloom outward and blow out, spreading until the whole screen
//   has burned to white.
//   Entrance (written this way; the exit is it backwards): starts pure white and cools down,
//   the new wallpaper's brightest areas showing first and the darks last.
//
//   intensity  how hard it blows out and blooms
//   spread     how far the bloom (and the white) reaches out from bright areas
//   tint       -1 cool ... 0 pure white ... +1 warm
//
// Three passes: bright parts down to 1/8 size, a blur across and down (its reach grows with
// the burn), then the burn itself. The order things go white in comes from each pixel's own
// brightness and the blurred brightness around it, so the white spreads OUT of bright areas.
import { FullscreenPass, deleteTarget, ensureTarget } from "../../gl";
import type { RenderTarget } from "../../types";
import { HEADER, num } from "../lib";
import type { TransitionFx } from "../types";

const DOWN = /* glsl */ `
void main() {
  vec2 t = 1.0 / u_res;
  vec3 c = vec3(0.0);
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) c += texture(u_input, v_uv + vec2(x, y) * t * 2.5).rgb;
  c /= 9.0;
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  // Bright parts weigh most: they're what blooms.
  o = vec4(c * (0.25 + 1.5 * smoothstep(0.3, 1.0, l)), 1.0);
}`;

const BLUR = /* glsl */ `
uniform vec2 u_dir;
void main() {
  vec3 c = texture(u_input, v_uv).rgb * 0.2270270270;
  c += (texture(u_input, v_uv + u_dir * 1.3846153846).rgb + texture(u_input, v_uv - u_dir * 1.3846153846).rgb) * 0.3162162162;
  c += (texture(u_input, v_uv + u_dir * 3.2307692308).rgb + texture(u_input, v_uv - u_dir * 3.2307692308).rgb) * 0.0702702703;
  o = vec4(c, 1.0);
}`;

const BURN = /* glsl */ `
uniform sampler2D u_bloom;
uniform float u_int, u_spread;
uniform vec3 u_tint;
void main() {
  vec4 src = texture(u_input, v_uv);                 // premultiplied
  vec3 bl = texture(u_bloom, v_uv).rgb;
  float b = 1.0 - u_p;                               // how burned: 0 = the picture, 1 = white
  float l = dot(src.rgb, vec3(0.2126, 0.7152, 0.0722));
  float lb = dot(bl, vec3(0.2126, 0.7152, 0.0722));
  // Brightness that leaks outward with the spread: bright areas and their surroundings go first.
  float key = clamp(max(l, lb * (0.6 + 1.2 * u_spread)), 0.0, 1.0);
  float start = (1.0 - key) * 0.78;
  float w = smoothstep(start, start + 0.22, b);
  // Blowing out on the way there: brighter, plus the bloom.
  vec3 c = src.rgb * (1.0 + u_int * 2.2 * b * b) + bl * u_int * (0.4 + 1.6 * u_spread) * b;
  c = 1.0 - exp(-c * 1.15);                         // soft shoulder, colours burn toward white
  c = mix(src.rgb, c, smoothstep(0.0, 0.08, b));    // exactly the picture at the end
  vec3 rgb = mix(c, u_tint, w);
  o = vec4(clamp(rgb, 0.0, 1.0), max(src.a, w));
}`;

const TINT_COOL = [0.72, 0.86, 1.0];
const TINT_WARM = [1.0, 0.85, 0.62];

const fx: TransitionFx = {
  id: "light_burn",
  name: "light_burn",
  order: 70,
  kind: "reveal",
  duration: 1400,
  params: [
    { key: "intensity", type: "range", min: 0, max: 2, step: 0.01, default: 1 },
    { key: "spread", type: "range", min: 0, max: 1, step: 0.01, default: 0.5 },
    { key: "tint", type: "range", min: -1, max: 1, step: 0.01, default: 0 },
  ],
  create(gl) {
    const down = new FullscreenPass(gl, HEADER + DOWN);
    const blur = new FullscreenPass(gl, HEADER + BLUR);
    const burn = new FullscreenPass(gl, HEADER + BURN);
    let a: RenderTarget | null = null;
    let b: RenderTarget | null = null;
    return {
      render(g, ctx, p) {
        const w = Math.max(1, Math.round(ctx.output.width / 8));
        const h = Math.max(1, Math.round(ctx.output.height / 8));
        a = ensureTarget(g, a, w, h);
        b = ensureTarget(g, b, w, h);
        const spread = num(p, "spread", 0.5);
        const burned = 1 - ctx.p;
        const base = { u_res: [ctx.output.width, ctx.output.height], u_p: ctx.p, u_lin: ctx.linear, u_time: ctx.elapsed / 1000, u_dpr: ctx.dpr, u_exit: ctx.exit ? 1 : 0 };
        down.draw(g, { u_input: ctx.input }, { ...base }, a);
        // The bloom reaches further as it burns (and with the spread).
        const reach = 1 + spread * 5 * burned;
        for (let i = 0; i < 2; i++) {
          const r = reach * (i + 1);
          blur.draw(g, { u_input: a.texture }, { u_dir: [r / w, 0] }, b);
          blur.draw(g, { u_input: b.texture }, { u_dir: [0, r / h] }, a);
        }
        const t = num(p, "tint", 0);
        const k = Math.abs(t);
        const to = t < 0 ? TINT_COOL : TINT_WARM;
        const tint = [0, 1, 2].map((i) => 1 + (to[i] - 1) * k);
        burn.draw(
          g,
          { u_input: ctx.input, u_bloom: a.texture },
          { ...base, u_int: num(p, "intensity", 1), u_spread: spread, u_tint: tint },
          ctx.output,
        );
      },
      dispose(g) {
        down.dispose(g);
        blur.dispose(g);
        burn.dispose(g);
        deleteTarget(g, a);
        deleteTarget(g, b);
      },
    };
  },
};

export default fx;
