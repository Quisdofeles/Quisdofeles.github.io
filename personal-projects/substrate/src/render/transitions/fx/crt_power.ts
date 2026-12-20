// CRT power on/off (v0.15, user asked).
//   Entrance (power on): black; a bright dot in the centre stretches into a thin horizontal
//   line, the line snaps open to full screen, then a burst of TV static, rolling bars and
//   flicker settles and clears into the picture.
//   Exit (power off): the picture squashes into a bright horizontal line, the line shrinks to
//   a dot, the dot glows a moment and fades to black. (Not the entrance backwards: no static
//   on the way out, and the dot lingers. `u_exit` tells them apart.)
//
//   static         how strong the snow is at its start
//   static_length  share of the entrance the static takes to clear (none on the way out)
//   roll           rolling bars' strength
//   flicker        brightness flicker while it settles
//   dot_glow       halo round the dot and line
//   curvature      slight tube bulge while it runs (flat again at the end)
import { shaderFx, num } from "../lib";

export default shaderFx({
  id: "crt_power",
  name: "crt_power",
  order: 80,
  kind: "reveal",
  duration: 1600,
  params: [
    { key: "static", type: "range", min: 0, max: 1, step: 0.01, default: 0.7 },
    { key: "static_length", type: "range", min: 0, max: 0.8, step: 0.01, default: 0.4 },
    { key: "roll", type: "range", min: 0, max: 1, step: 0.01, default: 0.5 },
    { key: "flicker", type: "range", min: 0, max: 1, step: 0.01, default: 0.5 },
    { key: "dot_glow", type: "range", min: 0, max: 2, step: 0.01, default: 1 },
    { key: "curvature", type: "toggle", default: true },
  ],
  frag: /* glsl */ `
uniform float u_static, u_slen, u_roll, u_flicker, u_glow, u_curve;

float sdBox(vec2 p, vec2 b, float r) { vec2 q = abs(p) - b + r; return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r; }

void main() {
  bool exitp = u_exit > 0.5;
  // The power part of the timeline (the static gets the rest, entrance only).
  float slen = exitp ? 0.0 : u_slen;
  float q = clamp(u_p / max(1.0 - slen, 0.001), 0.0, 1.0);
  float s = slen > 0.0 ? clamp((u_p - (1.0 - slen)) / slen, 0.0, 1.0) : 1.0;
  // Phases of q: dot, line, open. On the way out the dot lingers longer.
  float d1 = exitp ? 0.30 : 0.12;
  float d2 = exitp ? 0.55 : 0.42;
  float on = smoothstep(0.0, d1 * 0.8, q);                  // the dot lighting up
  float wide = smoothstep(d1, d2, q);                       // dot → line
  float open = smoothstep(d2, 1.0, q);                      // line → full screen
  wide = 1.0 - pow(1.0 - wide, 3.0);
  open = exitp ? open * open : 1.0 - pow(1.0 - open, 4.0);  // snaps open, eases shut

  // Tube bulge, gone by the end so the picture lands flat.
  vec2 uv = v_uv;
  float bulge = u_curve * (1.0 - smoothstep(0.7, 1.0, u_p)) * 0.12;
  vec2 cc = uv * 2.0 - 1.0;
  cc *= 1.0 + bulge * dot(cc.yx, cc.yx) * vec2(0.25, 0.35);
  uv = cc * 0.5 + 0.5;

  vec2 res = u_res;
  vec2 pc = (uv - 0.5) * res;                               // device px from the centre
  float dotR = 3.0 * u_dpr;
  float lineH = 1.2 * u_dpr;
  vec2 half_ = vec2(mix(dotR, res.x * 0.5, wide), mix(mix(dotR, lineH, wide), res.y * 0.5, open));
  // Round dot and line ends; the opening screen is a rectangle with tube-like soft corners.
  float sd = sdBox(pc, half_, min(min(half_.x, half_.y), 14.0 * u_dpr));
  float inside = 1.0 - smoothstep(-0.75, 0.75, sd);

  // The picture squashed into the box (that's how a tube collapses), white while it's thin.
  vec2 suv = clamp(pc / (2.0 * half_) + 0.5, 0.0, 1.0);
  // Rolling static tears the lines sideways a little.
  float snow = u_static * pow(1.0 - s, 1.6) * (exitp ? 0.0 : 1.0) * step(0.0001, slen);
  float row = floor(suv.y * res.y / (2.0 * u_dpr));
  suv.x += (hash12(vec2(row, floor(u_time * 60.0))) - 0.5) * 0.012 * snow;
  vec4 img = texture(u_input, suv);
  vec3 col = img.rgb;
  float white = 1.0 - smoothstep(0.35, 0.95, open);
  col = mix(col, vec3(img.a), white);                       // premultiplied white
  col *= 1.0 + 0.6 * white;

  // Settling: snow, rolling bars, flicker (entrance only).
  if (!exitp && slen > 0.0) {
    float settle = 1.0 - s;
    float n = hash12(floor(gl_FragCoord.xy / (1.5 * u_dpr)) + floor(u_time * 60.0) * vec2(17.0, 31.0));
    col = mix(col, vec3(n) * img.a, clamp(snow * 0.9, 0.0, 1.0));
    float bar = 0.5 + 0.5 * sin((v_uv.y + u_time * 0.7) * 6.2831853 * 1.5);
    col *= 1.0 - u_roll * settle * 0.55 * smoothstep(0.55, 1.0, bar);
    col *= 1.0 - u_flicker * settle * 0.45 * hash11(floor(u_time * 30.0) + 3.0);
  }

  // Edge falloff of the tube while it bulges.
  vec2 e = smoothstep(0.0, 0.02, uv) * smoothstep(0.0, 0.02, 1.0 - uv);
  float edge = mix(1.0, e.x * e.y, step(0.0001, bulge));

  // Halo round the dot and the line, fading as the screen opens.
  float glow = u_glow * on * (1.0 - smoothstep(0.0, 0.6, open)) * exp(-max(sd, 0.0) / (10.0 * u_dpr)) * 0.9;
  float a = inside * on * edge;
  vec3 rgb = col * a + vec3(glow);
  o = vec4(min(rgb, vec3(1.0)), clamp(max(img.a * a, glow), 0.0, 1.0));
}`,
  uniforms: (p) => ({
    u_static: num(p, "static", 0.7),
    u_slen: num(p, "static_length", 0.4),
    u_roll: num(p, "roll", 0.5),
    u_flicker: num(p, "flicker", 0.5),
    u_glow: num(p, "dot_glow", 1),
    u_curve: p.curvature === false ? 0 : 1,
  }),
});
