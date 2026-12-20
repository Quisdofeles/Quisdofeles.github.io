// Halftone (v0.15, user asked): the newspaper / comic print look. The image becomes a grid of
// dots whose size follows brightness: big dots where it's bright, tiny or none where it's dark
// (invert flips that: dots grow with darkness, like ink on paper).
//   dot_size    grid spacing, CSS px
//   shape       circle | square | line | diamond
//   angle       grid rotation, degrees
//   contrast    how hard brightness is pushed before it sets the dot size
//   color_mode  image: each dot in the image's own colour, on the background
//               ink: every dot in the ink colour, on the background
//               cmyk: four ink screens (cyan, magenta, yellow, black), each on its own angle
//                     (15°, 75°, 0°, 45° plus the grid angle), printed on the paper colour
// Every setting is a number, colour, option or toggle, so motion and transitions can move it.
import { hexToRgb, num, opt, singlePass } from "../lib/simple";

const SHAPES = ["circle", "square", "line", "diamond"] as const;
const MODES = ["image", "ink", "cmyk"] as const;

export default singlePass({
  id: "halftone",
  name: "halftone",
  order: 45,
  params: [
    { key: "dot_size", type: "range", min: 3, max: 48, step: 0.5, default: 9, unit: "px" },
    { key: "shape", type: "select", options: [...SHAPES], default: "circle" },
    { key: "angle", type: "range", min: 0, max: 90, step: 1, default: 45, unit: "°" },
    { key: "contrast", type: "range", min: 0.25, max: 3, step: 0.05, default: 1.2 },
    { key: "color_mode", type: "select", options: [...MODES], default: "image" },
    { key: "ink", type: "color", default: "#ffffff", when: (p) => p.color_mode === "ink" },
    { key: "background", type: "color", default: "#000000", when: (p) => p.color_mode !== "cmyk" },
    { key: "paper", type: "color", default: "#f3eee4", when: (p) => p.color_mode === "cmyk" },
    { key: "invert", type: "toggle", default: false },
  ],
  frag: /* glsl */ `
uniform float u_size, u_shape, u_angle, u_contrast, u_mode, u_invert;
uniform vec3 u_ink, u_bg, u_paper;

mat2 rot(float a) { float c = cos(a), s = sin(a); return mat2(c, -s, s, c); }


float tone(float v) {
  v = clamp((v - 0.5) * u_contrast + 0.5, 0.0, 1.0);
  return u_invert > 0.5 ? 1.0 - v : v;
}

// Dot of area ~v in a unit cell, antialiased over about one device pixel.
float dot_(vec2 f, float v) {
  float aa = 0.75 / u_size;
  if (v <= 0.002) return 0.0;
  float d, r;
  if (u_shape < 0.5)      { d = length(f);                r = sqrt(v) * 0.7071; }
  else if (u_shape < 1.5) { d = max(abs(f.x), abs(f.y));  r = sqrt(v) * 0.5; }
  else if (u_shape < 2.5) { d = abs(f.y);                 r = v * 0.5; }
  else                    { d = abs(f.x) + abs(f.y);      r = sqrt(v) * 0.7071; }
  return 1.0 - smoothstep(r - aa, r + aa, d);
}

vec3 sampleAt(vec2 centre) { return texture(u_input, clamp(centre / u_res, 0.0, 1.0)).rgb; }

// Ink amount (0..1) a cell's colour asks for on screen i (-1 = brightness, 0..3 = c m y k).
float amountOf(vec3 c, int i) {
  if (i < 0) return tone(luma(c));
  float k = 1.0 - max(c.r, max(c.g, c.b));
  float a = i == 3 ? k : ((1.0 - (i == 0 ? c.r : i == 1 ? c.g : c.b) - k) / max(1.0 - k, 0.001));
  // tone() reads brightness; ink is darkness, so it goes in flipped.
  return 1.0 - tone(1.0 - clamp(a, 0.0, 1.0));
}

// One screen at angle a: how much of this pixel the dots cover, and the colour of the cell
// whose dot covers it most. Dots past half a cell spill into the neighbours' cells (so big
// dots stay round and merge, like real print): the 4 neighbours are checked too.
float screenAt(vec2 px, float a, int i, out vec3 col) {
  mat2 r = rot(a);
  vec2 q = r * px / u_size;
  vec2 home = floor(q) + 0.5;
  float best = 0.0;
  col = vec3(0.0);
  for (int k = 0; k < 5; k++) {
    vec2 off = k == 0 ? vec2(0.0) : k == 1 ? vec2(1.0, 0.0) : k == 2 ? vec2(-1.0, 0.0) : k == 3 ? vec2(0.0, 1.0) : vec2(0.0, -1.0);
    vec2 cell = home + off;
    vec3 c = sampleAt(transpose(r) * cell * u_size);
    float cov = dot_(q - cell, amountOf(c, i));
    if (k == 0) col = c;
    if (cov > best) { best = cov; col = c; }
  }
  return best;
}

void main() {
  vec2 px = v_uv * u_res;
  if (u_mode < 1.5) {
    vec3 c;
    float cover = screenAt(px, u_angle, -1, c);
    // Image mode: each dot in its colour at full strength (the dot size already says how bright).
    vec3 inkCol = u_mode < 0.5 ? c / max(max(c.r, max(c.g, c.b)), 0.04) : u_ink;
    o = vec4(mix(u_bg, clamp(inkCol, 0.0, 1.0), cover), 1.0);
    return;
  }
  // CMYK: four screens, each with its own angle; inks multiply on the paper.
  const float D = 0.017453293;
  vec3 paper = u_paper;
  vec3 outc = paper;
  for (int i = 0; i < 4; i++) {
    float a = u_angle + (i == 0 ? 15.0 : i == 1 ? 75.0 : i == 2 ? 0.0 : 45.0) * D - 45.0 * D;
    vec3 c;
    float cover = screenAt(px, a, i, c);
    vec3 ink = i == 0 ? vec3(0.0, 0.68, 0.94) : i == 1 ? vec3(0.93, 0.0, 0.55) : i == 2 ? vec3(1.0, 0.93, 0.0) : vec3(0.08);
    outc *= mix(vec3(1.0), ink, cover);
  }
  o = vec4(outc, 1.0);
}`,
  uniforms: (p, ctx) => ({
    u_size: Math.max(2, num(p, "dot_size")) * ctx.dpr,
    u_shape: opt(p, "shape", SHAPES),
    u_angle: (num(p, "angle") * Math.PI) / 180,
    u_contrast: num(p, "contrast") || 1,
    u_mode: opt(p, "color_mode", MODES),
    u_invert: p.invert ? 1 : 0,
    u_ink: hexToRgb(String(p.ink ?? "#ffffff")),
    u_bg: hexToRgb(String(p.background ?? "#000000")),
    u_paper: hexToRgb(String(p.paper ?? "#f3eee4")),
  }),
});
