// The built-in ringed planet (v0.13): a black planet with a glowing rim, inside many thin
// glowing ring bands that flow round it (inner bands faster, like real rings) and shimmer.
// The planet throws its shadow on the rings; small moons ride in the ring plane.
//
// Drawn analytically in one fragment shader (a ray per pixel against a sphere and the ring
// plane), so it stays sharp at any zoom and any screen size, then a cheap glow pass at a
// quarter of the size bleeds the brightest parts into their surroundings.
//
// Settings (all numbers, so motion [~] can move them): ring tilt, ring angle, ring size,
// flow speed, glow. The camera is the Orbit (drag, wheel, auto-rotate).
import { FullscreenPass, ensureTarget, deleteTarget } from "../gl";
import type { RenderTarget } from "../types";
import type { CameraState } from "./orbit";

const SCENE = /* glsl */ `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 o;
uniform vec2 uRes;
uniform vec3 uRo, uFw, uRt, uUp;
uniform float uFocal;
uniform vec3 uN, uRx, uRy;
uniform vec3 uL;
uniform float uIn, uOut;
uniform float uFlow;
uniform float uTime;
uniform float uGlow;
uniform float uStars;
uniform float uPx;

float h3(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }

// Distant stars, fixed in the sky (they turn with the camera). Two layers: many faint, few bright.
vec3 stars(vec3 rd) {
  vec3 acc = vec3(0.0);
  for (int l = 0; l < 2; l++) {
    float S = l == 0 ? 90.0 : 34.0;
    vec3 p = rd * S;
    vec3 c = floor(p);
    float h = h3(c + float(l) * 17.0);
    if (h > (l == 0 ? 0.5 : 0.26)) continue;
    vec3 sp = c + 0.5 + (vec3(h3(c + 3.1), h3(c + 7.7), h3(c + 13.3)) - 0.5) * 0.6;
    float d = length(rd - normalize(sp)) / uPx; // in pixels
    float b = (l == 0 ? 0.55 : 1.6) * (0.3 + 0.7 * h3(c + 21.0));
    float tw = 0.75 + 0.25 * sin(uTime * (0.6 + 1.7 * h3(c + 5.0)) * 2.0 + h * 60.0);
    vec3 tint = mix(vec3(1.0, 0.86, 0.72), vec3(0.78, 0.86, 1.0), h3(c + 9.0));
    acc += tint * b * tw * (exp(-d * d * 0.9) + 0.06 * exp(-d * 0.6));
  }
  return acc * uStars;
}

float h1(float n) { return fract(sin(n * 127.1 + 311.7) * 43758.5453); }
float h2(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h2(i), h2(i + vec2(1, 0)), f.x), mix(h2(i + vec2(0, 1)), h2(i + vec2(1, 1)), f.x), f.y);
}
float vnoise1(float x) { return vnoise(vec2(x, 7.31)); }

// Ember colours: deep red -> orange -> amber -> near white.
vec3 heat(float t) {
  vec3 a = vec3(1.0, 0.07, 0.0), b = vec3(1.0, 0.24, 0.01), c = vec3(1.0, 0.48, 0.06), d = vec3(1.0, 0.84, 0.58);
  t = clamp(t, 0.0, 1.0);
  return t < 0.4 ? mix(a, b, t / 0.4) : t < 0.75 ? mix(b, c, (t - 0.4) / 0.35) : mix(c, d, (t - 0.75) / 0.25);
}

// One family of bands across the rings (u = 0 inner edge .. 1 outer edge).
//   n: bands, fill: share of bands that exist, wide: width range, arcs: bright arcs per turn.
void bands(float u, float fw, float phi, float r, float n, float seed, float fill, vec2 wide, float arcs, float gain,
           inout vec3 em, inout float dens) {
  float x = u * n;
  float i = floor(x);
  float f = fract(x);
  float hA = h1(i + seed), hB = h1(i * 1.731 + seed + 11.0), hC = h1(i * 2.317 + seed + 23.0);
  float on = step(1.0 - fill, hA);
  float hw = mix(wide.x, wide.y, hB);
  float prof = smoothstep(hw, hw * 0.2, abs(f - 0.5));
  // Each band burns hotter in its middle.
  float core = smoothstep(hw * 0.75, 0.0, abs(f - 0.5));
  // Too fine for the pixel: show its average instead of aliasing.
  float aa = clamp(fw * n * 1.6 - 0.4, 0.0, 1.0);
  prof = mix(prof, hw * 1.2, aa);
  core = mix(core, hw * 0.5, aa);
  // Flow: inner bands go round faster (Kepler-ish), each band its own speed.
  float omega = 0.22 * pow(uIn / r, 1.5) * mix(0.7, 1.3, hC);
  float a = phi - uTime * omega;
  vec2 cp = vec2(cos(a), sin(a)) * arcs + vec2(hA, hC) * 97.0;
  float arc = smoothstep(0.2, 0.8, vnoise(cp));
  // Shimmer: a slow flicker along each band.
  float sh = 0.85 + 0.15 * sin(uTime * (1.3 + 2.0 * hB) + hA * 40.0 + phi * 3.0);
  float I = on * prof * mix(0.12, 2.0, arc) * mix(0.3, 1.0, hB) * sh * gain;
  float t = hC * 0.72 + core * 0.3 * hB;
  em += heat(t) * I * (1.0 + core * hB * 0.8);
  dens += I;
}

// How lit the rim is at screen direction q (from the planet's centre): brightest towards the
// light. With the light straight behind the planet or behind the camera, evenly all round.
float rimSide(vec3 q, vec3 rd) {
  vec3 lp = uL - rd * dot(uL, rd);
  float len = length(lp);
  float toward = dot(q, lp / max(len, 1e-4));
  return mix(0.85, 0.5 + 0.5 * toward, smoothstep(0.05, 0.35, len));
}

void main() {
  vec2 p = (gl_FragCoord.xy - 0.5 * uRes) / (0.5 * uRes.y);
  vec3 ro = uRo;
  vec3 rd = normalize(uFw * uFocal + uRt * p.x + uUp * p.y);

  // Sphere (radius 1 at the origin).
  float b = dot(ro, rd);
  float c = dot(ro, ro) - 1.0;
  float disc = b * b - c;
  bool hitS = disc > 0.0 && (-b - sqrt(max(disc, 0.0))) > 0.0;
  float ts = hitS ? -b - sqrt(disc) : 1e9;
  float dmin = length(ro - rd * b); // closest the ray gets to the planet's centre

  vec3 bg = vec3(0.010, 0.006, 0.005);
  if (!hitS) bg += stars(rd);
  vec3 col = bg;

  // Glow around the planet (the eclipse rim), stronger on the side the light comes from.
  vec3 halo = vec3(0.0);
  if (b < 0.0) {
    float x = max(dmin - 1.0, 0.0);
    vec3 q = normalize(ro - rd * b);
    float side = rimSide(q, rd);
    float h = 3.4 * exp(-x * 15.0) + 0.8 * exp(-x * 5.0) + 0.1 * exp(-x * 1.6);
    halo = mix(heat(0.95), heat(0.25), clamp(x * 2.8, 0.0, 1.0)) * h * side * uGlow;
    if (hitS) halo = vec3(0.0);
  }

  if (hitS) {
    vec3 nrm = normalize(ro + rd * ts);
    float mu = clamp(dot(nrm, -rd), 0.0, 1.0);
    vec3 np = nrm - rd * dot(nrm, rd);
    float side = rimSide(np / max(length(np), 1e-4), rd);
    vec3 body = vec3(0.016, 0.009, 0.007) * (0.5 + 0.5 * mu);
    float rim = 5.0 * pow(1.0 - mu, 6.0) + 0.3 * pow(1.0 - mu, 2.5);
    col = body + heat(0.9) * rim * side * uGlow;
  }

  // Ring plane.
  float dn = dot(rd, uN);
  float tR = abs(dn) > 1e-6 ? -dot(ro, uN) / dn : -1.0;
  vec3 em = vec3(0.0);
  float dens = 0.0;
  bool ringFront = false;
  if (tR > 0.0) {
    vec3 hp = ro + rd * tR;
    float r = length(hp);
    if (r > uIn && r < uOut && !(hitS && ts < tR)) {
      float u = (r - uIn) / (uOut - uIn);
      // Pixel footprint across the rings, for filtering bands finer than a pixel.
      float fw = length(vec2(dFdx(u), dFdy(u)));
      fw = min(fw, 1.0);
      float phi = atan(dot(hp, uRy), dot(hp, uRx));
      // Zones: a few wide groups with dark gaps between, like divisions in real rings.
      float zone = smoothstep(0.25, 0.6, vnoise1(u * 6.0 + 3.0)) * 0.92 + 0.08;
      float edge = smoothstep(0.0, 0.025, u) * smoothstep(1.0, 0.86, u);
      float g = zone * edge;
      bands(u, fw, phi, r, 9.0, 1.0, 0.7, vec2(0.30, 0.48), 1.0, 0.4 * g, em, dens);
      bands(u, fw, phi, r, 20.0, 5.0, 0.74, vec2(0.26, 0.48), 1.0, 3.4 * g, em, dens);
      bands(u, fw, phi, r, 70.0, 9.0, 0.45, vec2(0.10, 0.32), 1.8, 0.7 * g, em, dens);
      // The planet's shadow: points with the planet between them and the light.
      float sp = dot(hp, uL);
      if (sp < 0.0) {
        float dp = length(hp - uL * sp);
        float shade = mix(0.08, 1.0, smoothstep(0.92, 1.12, dp));
        em *= shade;
        dens *= shade;
      }
      ringFront = !(hitS) ? tR < -b : true;
    }
  }

  // Moons riding in the ring plane (small, very bright), hidden behind the planet.
  vec3 moons = vec3(0.0);
  for (int k = 0; k < 3; k++) {
    float fk = float(k);
    float rr = mix(uIn, uOut, 0.18 + 0.34 * fk);
    float ang = 1.7 + fk * 2.3 + uTime * 0.22 * pow(uIn / rr, 1.5);
    vec3 mp = (cos(ang) * uRx + sin(ang) * uRy) * rr;
    vec3 v = mp - ro;
    float along = dot(v, rd);
    if (along <= 0.0) continue;
    if (hitS && ts < along) continue;
    float d = length(v - rd * along) / along * uFocal; // in screen units
    float s = 0.0055;
    moons += heat(0.95) * (exp(-d * d / (s * s)) * 3.0 + exp(-d / (s * 4.0)) * 0.6);
  }

  // Composite: what's behind the rings, the rings (they block a little light), the rest.
  float alpha = clamp(dens * 0.55, 0.0, 0.85);
  if (ringFront) col = (col + halo) * (1.0 - alpha) + em;
  else col = col * (1.0 - alpha) + em + halo;
  col += moons;

  // Bright parts burn towards white.
  // Keeps the hue (reds stay red) until it's very bright, then burns to white.
  float L = max(max(col.r, col.g), col.b) + 1e-5;
  float mapped = 1.0 - exp(-L * 1.4);
  col = mix(col / L * mapped, vec3(mapped), smoothstep(1.2, 4.5, L) * 0.85);
  o = vec4(col, 1.0);
}`;

const HEAD = /* glsl */ `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 o;
uniform sampler2D u_input;
`;
// Keep the brightest light, at a quarter of the size.
const EXTRACT = HEAD + /* glsl */ `
uniform vec2 u_px;
void main() {
  vec3 c = vec3(0.0);
  for (int y = -1; y <= 1; y += 2) for (int x = -1; x <= 1; x += 2) c += texture(u_input, v_uv + vec2(x, y) * u_px).rgb;
  c *= 0.25;
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  o = vec4(c * smoothstep(0.3, 0.9, l), 1.0);
}`;
const BLUR = HEAD + /* glsl */ `
uniform vec2 u_dir;
void main() {
  vec3 c = texture(u_input, v_uv).rgb * 0.2270270270;
  c += texture(u_input, v_uv + u_dir * 1.3846153846).rgb * 0.3162162162;
  c += texture(u_input, v_uv - u_dir * 1.3846153846).rgb * 0.3162162162;
  c += texture(u_input, v_uv + u_dir * 3.2307692308).rgb * 0.0702702703;
  c += texture(u_input, v_uv - u_dir * 3.2307692308).rgb * 0.0702702703;
  o = vec4(c, 1.0);
}`;
const COMBINE = HEAD + /* glsl */ `
uniform sampler2D u_glow;
uniform float u_amount;
void main() {
  vec3 c = texture(u_input, v_uv).rgb;
  vec3 g = texture(u_glow, v_uv).rgb;
  // Screen-add so it never clips harshly.
  o = vec4(1.0 - (1.0 - c) * exp(-g * u_amount), 1.0);
}`;

export interface PlanetParams {
  stars?: number;
  tilt: number;
  angle: number;
  size: number;
  flow: number;
  glow: number;
}

/** Camera distance at zoom 1, and the lens: the planet fills about half the screen height,
 *  the rings run off the sides. */
const DIST = 12;
const FOCAL = 5.8;
const RING_IN = 1.22;
const RING_SPAN = 2.65;
/** Towards the light: behind the planet, up and to the left (the shadow falls front right). */
const LIGHT = norm([-0.55, 0.32, -0.78]);

function norm(v: number[]) {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}
function cross(a: number[], b: number[]) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

/** Draws the planet into a target (or the bound framebuffer). Works in any WebGL2 context. */
export class PlanetRenderer {
  private scene: FullscreenPass;
  private extract: FullscreenPass;
  private blur: FullscreenPass;
  private combine: FullscreenPass;
  private main: RenderTarget | null = null;
  private a: RenderTarget | null = null;
  private b: RenderTarget | null = null;

  constructor(gl: WebGL2RenderingContext) {
    this.scene = new FullscreenPass(gl, SCENE);
    this.extract = new FullscreenPass(gl, EXTRACT);
    this.blur = new FullscreenPass(gl, BLUR);
    this.combine = new FullscreenPass(gl, COMBINE);
  }

  /** `flowTime`: seconds of flow so far (already scaled by the flow speed). */
  draw(gl: WebGL2RenderingContext, w: number, h: number, p: PlanetParams, cam: CameraState, flowTime: number, out: RenderTarget | null) {
    const d = DIST * cam.zoom;
    const cp = Math.cos(cam.pitch);
    const ro = [d * cp * Math.sin(cam.yaw), d * Math.sin(cam.pitch), d * cp * Math.cos(cam.yaw)];
    const fw = norm([-ro[0], -ro[1], -ro[2]]);
    const rt = norm(cross(fw, [0, 1, 0]));
    const up = cross(rt, fw);
    // Ring plane: level, tipped towards the default camera by `tilt`, then rolled by `angle`.
    const t = (p.tilt * Math.PI) / 180;
    const an = (p.angle * Math.PI) / 180;
    const n0 = [0, Math.cos(t), Math.sin(t)];
    const n = [n0[0] * Math.cos(an) - n0[1] * Math.sin(an), n0[0] * Math.sin(an) + n0[1] * Math.cos(an), n0[2]];
    const rx = norm(cross(n, Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]));
    const ry = cross(n, rx);
    this.main = ensureTarget(gl, this.main, w, h);
    this.scene.draw(
      gl,
      {},
      {
        uRes: [w, h],
        uRo: ro,
        uFw: fw,
        uRt: rt,
        uUp: up,
        uFocal: FOCAL,
        uN: n,
        uRx: rx,
        uRy: ry,
        uL: LIGHT,
        uIn: RING_IN,
        uOut: RING_IN + RING_SPAN * p.size,
        uTime: flowTime,
        uGlow: 0.55 + 0.45 * p.glow,
        uStars: p.stars ?? 1,
        // Angle of one pixel (stars stay one pixel wide at any size and zoom).
        uPx: 1 / (FOCAL * 0.5 * h),
      },
      this.main,
    );
    // Glow: brightest light at 1/4 size, blurred twice, added back over the scene.
    const qw = Math.max(1, Math.ceil(w / 4));
    const qh = Math.max(1, Math.ceil(h / 4));
    this.a = ensureTarget(gl, this.a, qw, qh);
    this.b = ensureTarget(gl, this.b, qw, qh);
    this.extract.draw(gl, { u_input: this.main.texture }, { u_px: [1 / w, 1 / h] }, this.a);
    const reach = Math.max(1, h / 1440) * 2.2;
    for (const s of [reach, reach * 2.2]) {
      this.blur.draw(gl, { u_input: this.a.texture }, { u_dir: [s / qw, 0] }, this.b);
      this.blur.draw(gl, { u_input: this.b.texture }, { u_dir: [0, s / qh] }, this.a);
    }
    if (!out) gl.bindFramebuffer(gl.FRAMEBUFFER, null), gl.viewport(0, 0, w, h);
    this.combine.draw(gl, { u_input: this.main.texture, u_glow: this.a.texture }, { u_amount: 0.9 * p.glow }, out);
  }

  dispose(gl: WebGL2RenderingContext) {
    for (const pass of [this.scene, this.extract, this.blur, this.combine]) pass.dispose(gl);
    for (const t of [this.main, this.a, this.b]) deleteTarget(gl, t);
  }
}
