// Draws the Earth (v0.16). The sphere is cut into Web Mercator map tiles: a quadtree picks the
// tiles on screen at the detail the camera needs (coarser towards the horizon and the edge of
// the disc), each drawn as a small curved patch. A patch shows the sharpest loaded picture of
// its area, fading in over the coarser one under it; until anything loads, the bundled
// whole-planet maps show. The poles past the tiles' ±85° come from those maps too.
//
// One pass draws the ground (day picture, night lights, or both split by the real sun, plus
// optional clouds); a second, full-screen pass adds the atmosphere: a thin glow round the
// planet and haze towards the horizon, warm along the sunset line.
//
// Positions are kept relative to each patch's centre and the camera offset is worked out in
// double precision on the CPU, so the ground stays steady down to street-block distances.
import { FullscreenPass, compileProgram, ensureTarget, deleteTarget } from "../../gl";
import type { RenderTarget } from "../../types";
import { FADE_S, LAYER_MAX_Z, PAD, TileStore, type LayerName, type Tile } from "./tiles";
import { MERC_LIMIT, cross, dir, dot, len, norm, scale, sub, tilePoint, type Vec3 } from "./geo";

export interface EarthCamera {
  lat: number;
  lon: number;
  /** Height above the ground, in Earth radii. */
  alt: number;
  /** Looking towards the horizon (radians, 0 = straight down). */
  tilt: number;
}

export type EarthMode = "day" | "night" | "live";

export interface EarthLook {
  mode: EarthMode;
  /** Direction to the sun (live), or the light (day). */
  sun: Vec3;
  atmosphere: number;
  lights: number;
  /** Cloud cover shown, 0..1 (0 = none). */
  clouds: number;
  /** Seconds on the shared clock (cloud drift). */
  cloudTime: number;
}

export const FOV = (30 * Math.PI) / 180;
const SEG = 16;
/** Split a tile when it would cover more than this many pixels across. */
const SPLIT_PX = 400;
const MAX_GEO_Z = 15;
const MIN_GEO_Z = 3;
/** Seconds between cloud maps. */
const CLOUD_STEP = 3;

const TILE_VS = /* glsl */ `#version 300 es
in vec3 aPos;
in vec2 aUV;
in vec2 aLL;
in vec3 aN;
uniform vec3 uOff;
uniform vec3 uR, uU, uF;
uniform vec2 uProj;
uniform vec2 uNF;
out vec2 vUV;
out vec2 vLL;
out vec3 vN;
void main() {
  vec3 rel = aPos + uOff;
  vec3 cs = vec3(dot(uR, rel), dot(uU, rel), dot(uF, rel));
  vUV = aUV;
  vLL = aLL;
  vN = aN;
  float n = uNF.x, f = uNF.y;
  gl_Position = vec4(cs.x * uProj.x, cs.y * uProj.y, (cs.z * (f + n) - 2.0 * f * n) / (f - n), cs.z);
}`;

const TILE_FS = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUV;
in vec2 vLL;
in vec3 vN;
out vec4 o;
uniform sampler2D uDA, uDB, uNA, uNB;
// Where this patch sits in each picture: (scale, offset x, offset y, 1 = the whole-planet map).
uniform vec4 uDRA, uDRB, uNRA, uNRB;
uniform float uDFade, uNFade;
// 0..1: how far the night lights are magnified past their own detail (then the day picture
// shapes them: built-up land glows, water and fields stay dark).
uniform float uNMag;
uniform int uMode;
uniform vec3 uSun;
uniform float uLights, uClouds, uAtmo;

vec2 eq() { return vec2(vLL.y / 6.2831853 + 0.5, 0.5 - vLL.x / 3.14159265); }
vec3 samp(sampler2D t, vec4 r) {
  vec2 uv = r.w > 0.5 ? eq() : vUV * r.x + r.yz;
  return texture(t, uv).rgb;
}

// Smooth (B-spline) sampling from 4 bilinear taps: the night lights are only 500 m per pixel,
// so close up they would show as squares; this keeps them a soft glow.
vec4 cubic(float v) {
  vec4 n = vec4(1.0, 2.0, 3.0, 4.0) - v;
  vec4 s = n * n * n;
  float x = s.x, y = s.y - 4.0 * s.x, z = s.z - 4.0 * s.y + 6.0 * s.x;
  return vec4(x, y, z, 6.0 - x - y - z) / 6.0;
}
vec3 sampSmooth(sampler2D t, vec4 r) {
  vec2 uv = r.w > 0.5 ? eq() : vUV * r.x + r.yz;
  vec2 ts = vec2(textureSize(t, 0));
  vec2 p = uv * ts - 0.5;
  vec2 f = fract(p);
  p -= f;
  vec4 xc = cubic(f.x), yc = cubic(f.y);
  vec4 c = p.xxyy + vec2(-0.5, 1.5).xyxy;
  vec4 sw = vec4(xc.xz + xc.yw, yc.xz + yc.yw);
  vec4 off = (c + vec4(xc.yw, yc.yw) / sw) / ts.xxyy;
  vec3 s0 = texture(t, off.xz).rgb, s1 = texture(t, off.yz).rgb, s2 = texture(t, off.xw).rgb, s3 = texture(t, off.yw).rgb;
  float sx = sw.x / (sw.x + sw.y), sy = sw.z / (sw.z + sw.w);
  vec3 smoothC = mix(mix(s3, s2, sx), mix(s1, s0, sx), sy);
  // At a tile's edge the wide taps would reach past it (a seam): plain sampling there.
  if (r.w > 0.5) return smoothC;
  vec2 e = min(uv, 1.0 - uv) * ts;
  return mix(texture(t, uv).rgb, smoothC, smoothstep(0.5, 2.0, min(e.x, e.y)));
}

// Clouds come from a map made every few seconds (see CLOUD_FS), turned slowly eastward here.
uniform sampler2D uCA, uCB;
uniform float uCloudF, uCloudRot;
float clouds(vec3 n) {
  float c = cos(uCloudRot), s = sin(uCloudRot);
  vec3 p = vec3(c * n.x - s * n.z, n.y, s * n.x + c * n.z);
  vec2 uv = vec2(atan(p.x, p.z) / 6.2831853 + 0.5, 0.5 - asin(clamp(p.y, -1.0, 1.0)) / 3.14159265);
  // Gradients without the jump where longitude wraps (it would draw a seam).
  vec2 gx = dFdx(uv), gy = dFdy(uv);
  gx.x = fract(gx.x + 0.5) - 0.5;
  gy.x = fract(gy.x + 0.5) - 0.5;
  return mix(textureGrad(uCA, uv, gx, gy).r, textureGrad(uCB, uv, gx, gy).r, uCloudF);
}

void main() {
  vec3 n = normalize(vN);
  vec3 day = (uMode == 1 && uNMag <= 0.0) ? vec3(0.0) : mix(samp(uDB, uDRB), samp(uDA, uDRA), uDFade);
  vec3 night = uMode == 0 ? vec3(0.0) : mix(sampSmooth(uNB, uNRB), sampSmooth(uNA, uNRA), uNFade);
  // City lights are the bright, warm part of the night picture.
  float lum = max(night.r, max(night.g, night.b));
  float lightMask = smoothstep(0.16, 0.55, lum);
  if (uNMag > 0.0) {
    // Urban ground is grey and bright in the day picture; water and forest are dark or green.
    float dl = dot(day, vec3(0.3, 0.5, 0.2));
    float grey = 1.0 - smoothstep(0.04, 0.16, max(max(day.r, day.g), day.b) - min(min(day.r, day.g), day.b));
    float urban = smoothstep(0.1, 0.6, dl) * mix(0.35, 1.0, grey);
    urban *= urban;
    // Up close the lights read as streets and lit blocks: warm, uneven, never a flat sheet.
    vec3 shaped = mix(vec3(0.03), vec3(1.0, 0.8, 0.58), urban) * 0.95;
    night *= mix(vec3(1.0), shaped, lightMask * uNMag);
  }
  night *= mix(1.0, uLights, lightMask);
  // Keep the brightest cores from flattening into white.
  night = night / (1.0 + max(night - 0.7, 0.0) * 0.8);
  float d = dot(n, uSun);
  float cl = uClouds > 0.001 ? clouds(n) * uClouds : 0.0;
  vec3 col;
  if (uMode == 0) {
    float sh = 0.64 + 0.36 * max(d, 0.0);
    col = mix(day * sh, vec3(0.93) * sh, cl * 0.85);
  } else if (uMode == 1) {
    col = night * (1.0 - cl * 0.55) + vec3(0.035, 0.045, 0.07) * cl;
  } else {
    float dw = smoothstep(-0.04, 0.12, d);
    float tw = exp(-pow(d / 0.07, 2.0));
    vec3 warm = mix(vec3(1.0), vec3(1.0, 0.72, 0.5), tw * 0.7);
    float sunlit = clamp(d * 1.5 + 0.06, 0.0, 1.0);
    vec3 lit = day * (0.12 + 1.02 * sunlit) * warm;
    lit = mix(lit, vec3(0.95, 0.94, 0.92) * (0.06 + 1.0 * sunlit) * warm, cl * 0.85);
    vec3 dark = night * (1.0 - cl * 0.6) + vec3(0.03, 0.04, 0.06) * cl * 0.5;
    col = mix(dark, lit, dw);
    // The sunset line: a thin warm glow where the sun sits on the horizon.
    col += vec3(1.0, 0.46, 0.16) * exp(-pow((d + 0.01) / 0.06, 2.0)) * 0.11 * uAtmo;
  }
  o = vec4(col, 1.0);
}`;

// The cloud map: the whole planet (equirectangular), made every CLOUD_STEP s, two kept and
// crossfaded, so the costly noise runs on 2 million pixels every few seconds instead of every
// pixel of both screens every frame.
const CLOUD_FS = /* glsl */ `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 o;
uniform float uCloudT;
float hash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float noise(vec3 x) {
  vec3 i = floor(x), f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash(i), hash(i + vec3(1, 0, 0)), f.x), mix(hash(i + vec3(0, 1, 0)), hash(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(hash(i + vec3(0, 0, 1)), hash(i + vec3(1, 0, 1)), f.x), mix(hash(i + vec3(0, 1, 1)), hash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
float fbm(vec3 p) {
  float a = 0.5, s = 0.0;
  for (int i = 0; i < 5; i++) { s += a * noise(p); p = p * 2.03 + vec3(1.7, 9.2, 3.1); a *= 0.5; }
  return s;
}
// Soft, swirled cloud cover that drifts slowly eastward.
float clouds(vec3 n) {
  float t = uCloudT;
  vec3 p = n * 3.2;
  vec3 w = vec3(fbm(p + vec3(0.0, t * 0.01, 0.0)), fbm(p + vec3(5.2, 1.3, t * 0.008)), fbm(p + vec3(t * 0.006, 7.1, 2.4)));
  float f = fbm(p * 2.6 + w * 2.2);
  float band = 0.96 + 0.1 * cos(asin(clamp(n.y, -1.0, 1.0)) * 6.0); // a little more at the storm latitudes
  return smoothstep(0.45, 0.7, f * band) * 0.95;
}

void main() {
  float lat = (0.5 - v_uv.y) * 3.14159265, lon = (v_uv.x - 0.5) * 6.2831853;
  o = vec4(clouds(vec3(cos(lat) * sin(lon), sin(lat), cos(lat) * cos(lon))), 0.0, 0.0, 1.0);
}`;

const ATMO_FS = /* glsl */ `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 o;
uniform vec3 uC, uR, uU, uF;
uniform vec2 uProj;
uniform vec3 uSun;
uniform float uMode;
uniform float uAtmo;
const float RA = 1.045;
const float H = 0.011;
float hash12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
void main() {
  vec2 ndc = v_uv * 2.0 - 1.0;
  vec3 rd = normalize(uF + uR * (ndc.x / uProj.x) + uU * (ndc.y / uProj.y));
  vec3 ro = uC;
  float b = dot(ro, rd);
  float disc = b * b - (dot(ro, ro) - RA * RA);
  if (disc <= 0.0) { o = vec4(0.0); return; }
  float sq = sqrt(disc);
  float t0 = max(-b - sq, 0.0), t1 = -b + sq;
  if (t1 <= 0.0) { o = vec4(0.0); return; }
  float dp = b * b - (dot(ro, ro) - 1.0);
  if (dp > 0.0) { float th = -b - sqrt(dp); if (th > 0.0) t1 = min(t1, th); }
  const int N = 12;
  float ds = (t1 - t0) / float(N);
  float j = hash12(gl_FragCoord.xy);
  vec3 acc = vec3(0.0);
  for (int i = 0; i < N; i++) {
    vec3 p = ro + rd * (t0 + (float(i) + j) * ds);
    float r = length(p);
    float dens = exp(-(r - 1.0) / H) * ds;
    vec3 nrm = p / r;
    float s = dot(nrm, uSun);
    if (uMode > 1.5) {
      float lit = smoothstep(-0.18, 0.25, s);
      acc += dens * (vec3(0.3, 0.55, 1.0) * lit + vec3(1.0, 0.48, 0.2) * exp(-pow((s + 0.03) / 0.15, 2.0)) * 0.45 + vec3(0.02, 0.03, 0.07));
    } else if (uMode > 0.5) {
      acc += dens * vec3(0.12, 0.19, 0.42);
    } else {
      acc += dens * vec3(0.3, 0.55, 1.0) * (0.75 + 0.25 * max(s, 0.0));
    }
  }
  o = vec4(1.0 - exp(-acc * 3.2 * uAtmo), 1.0);
}`;

interface Mesh {
  vao: WebGLVertexArrayObject;
  buf: WebGLBuffer;
  center: Vec3;
  used: number;
}

interface Bounds {
  center: Vec3;
  /** Angle from the centre to the farthest corner. */
  ang: number;
  /** Straight-line radius round the centre that holds the patch. */
  rho: number;
}

interface Leaf {
  z: number;
  x: number;
  y: number;
  dist: number;
}

export class GlobeRenderer {
  readonly store: TileStore;
  private tileProg: WebGLProgram;
  private atmo: FullscreenPass;
  private cloudGen: FullscreenPass;
  private cloudA: RenderTarget | null = null;
  private cloudB: RenderTarget | null = null;
  private cloudK = -1;
  private loc = new Map<string, WebGLUniformLocation | null>();
  private meshes = new Map<string, Mesh>();
  private bounds = new Map<string, Bounds>();
  private caps: Mesh[] = [];
  private ibo: WebGLBuffer;
  private capIbo: WebGLBuffer;
  private capCount = 0;
  private baseDay: WebGLTexture | null = null;
  private baseNight: WebGLTexture | null = null;
  private target: RenderTarget | null = null;
  /** A tile still fading in: keep drawing. */
  fading = false;
  /** Last frame: patches drawn, deepest tile level. */
  stats = { leaves: 0, maxZ: 0, textures: 0 };
  /** Last frame: whether day pictures from tiles (EOX) were on screen. */
  usedDayTiles = false;

  constructor(
    private gl: WebGL2RenderingContext,
    onLoaded: () => void,
  ) {
    this.store = new TileStore(gl, onLoaded);
    this.tileProg = compileProgram(gl, TILE_VS, TILE_FS);
    this.atmo = new FullscreenPass(gl, ATMO_FS);
    this.cloudGen = new FullscreenPass(gl, CLOUD_FS);
    const idx: number[] = [];
    for (let j = 0; j < SEG; j++)
      for (let i = 0; i < SEG; i++) {
        const a = j * (SEG + 1) + i;
        idx.push(a, a + 1, a + SEG + 1, a + 1, a + SEG + 2, a + SEG + 1);
      }
    this.ibo = gl.createBuffer()!;
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(idx), gl.STATIC_DRAW);
    // Polar caps: 64 around × 4 rings, from the tiles' edge to the pole.
    const CA = 64, CR = 4;
    const cidx: number[] = [];
    for (let j = 0; j < CR; j++)
      for (let i = 0; i < CA; i++) {
        const a = j * (CA + 1) + i;
        cidx.push(a, a + 1, a + CA + 1, a + 1, a + CA + 2, a + CA + 1);
      }
    this.capIbo = gl.createBuffer()!;
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.capIbo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(cidx), gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);
    this.capCount = cidx.length;
    for (const north of [true, false]) {
      const pts: { lat: number; lon: number; u: number; v: number }[] = [];
      for (let j = 0; j <= CR; j++)
        for (let i = 0; i <= CA; i++) {
          const f = j / CR;
          // Rows run southward, like the tiles (keeps the same winding).
          const lat = north ? Math.PI / 2 - (Math.PI / 2 - MERC_LIMIT) * f : -MERC_LIMIT - (Math.PI / 2 - MERC_LIMIT) * f;
          pts.push({ lat, lon: -Math.PI + (2 * Math.PI * i) / CA, u: i / CA, v: f });
        }
      this.caps.push(this.makeMesh(pts, dir(north ? Math.PI / 2 : -Math.PI / 2, 0), this.capIbo));
    }
  }

  /** The bundled whole-planet maps (shown until tiles load, and offline). */
  async loadBase(dayUrl: string, nightUrl: string) {
    const load = async (url: string) => {
      const bmp = await createImageBitmap(await (await fetch(url)).blob());
      const gl = this.gl;
      const tex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, bmp);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.bindTexture(gl.TEXTURE_2D, null);
      bmp.close();
      return tex;
    };
    [this.baseDay, this.baseNight] = await Promise.all([load(dayUrl), load(nightUrl)]);
  }

  get ready() {
    return !!this.baseDay && !!this.baseNight;
  }

  private u(name: string) {
    if (!this.loc.has(name)) this.loc.set(name, this.gl.getUniformLocation(this.tileProg, name));
    return this.loc.get(name)!;
  }

  private makeMesh(pts: { lat: number; lon: number; u: number; v: number }[], center: Vec3, ibo: WebGLBuffer): Mesh {
    const gl = this.gl;
    const data = new Float32Array(pts.length * 10);
    pts.forEach((p, k) => {
      const d = dir(p.lat, p.lon);
      data.set([d[0] - center[0], d[1] - center[1], d[2] - center[2], p.u, p.v, p.lat, p.lon, d[0], d[1], d[2]], k * 10);
    });
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    const buf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    const attr = (name: string, size: number, off: number) => {
      const l = gl.getAttribLocation(this.tileProg, name);
      if (l < 0) return;
      gl.enableVertexAttribArray(l);
      gl.vertexAttribPointer(l, size, gl.FLOAT, false, 40, off * 4);
    };
    attr("aPos", 3, 0);
    attr("aUV", 2, 3);
    attr("aLL", 2, 5);
    attr("aN", 3, 7);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    return { vao, buf, center, used: 0 };
  }

  private mesh(z: number, x: number, y: number, frame: number): Mesh {
    const key = `${z}/${x}/${y}`;
    let m = this.meshes.get(key);
    if (!m) {
      const pts: { lat: number; lon: number; u: number; v: number }[] = [];
      for (let j = 0; j <= SEG; j++)
        for (let i = 0; i <= SEG; i++) {
          const p = tilePoint(z, x, y, i / SEG, j / SEG);
          pts.push({ ...p, u: i / SEG, v: j / SEG });
        }
      m = this.makeMesh(pts, this.bound(z, x, y).center, this.ibo);
      this.meshes.set(key, m);
    }
    m.used = frame;
    return m;
  }

  private bound(z: number, x: number, y: number): Bounds {
    const key = `${z}/${x}/${y}`;
    let b = this.bounds.get(key);
    if (!b) {
      const c = tilePoint(z, x, y, 0.5, 0.5);
      const center = dir(c.lat, c.lon);
      let ang = 0;
      for (const [u, v] of [[0, 0], [1, 0], [0, 1], [1, 1], [0.5, 0], [0.5, 1], [0, 0.5], [1, 0.5]]) {
        const p = tilePoint(z, x, y, u, v);
        ang = Math.max(ang, Math.acos(Math.max(-1, Math.min(1, dot(center, dir(p.lat, p.lon))))));
      }
      // The chord to the farthest corner, plus the bulge of the surface above the chord plane.
      const rho = 2 * Math.sin(ang / 2) + (1 - Math.cos(ang));
      b = { center, ang, rho };
      if (this.bounds.size > 20000) this.bounds.clear();
      this.bounds.set(key, b);
    }
    return b;
  }

  /** Keep the two cloud maps either side of now; returns the crossfade between them. */
  private updateClouds(t: number): number {
    const gl = this.gl;
    const k = Math.floor(t / CLOUD_STEP);
    if (k !== this.cloudK) {
      const make = (target: RenderTarget | null, at: number) => {
        const out = ensureTarget(gl, target, 2048, 1024);
        this.cloudGen.draw(gl, {}, { uCloudT: at }, out);
        gl.bindTexture(gl.TEXTURE_2D, out.texture);
        gl.generateMipmap(gl.TEXTURE_2D);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
        gl.bindTexture(gl.TEXTURE_2D, null);
        return out;
      };
      if (k === this.cloudK + 1 && this.cloudB) {
        [this.cloudA, this.cloudB] = [this.cloudB, this.cloudA];
        this.cloudB = make(this.cloudB, (k + 1) * CLOUD_STEP);
      } else {
        this.cloudA = make(this.cloudA, k * CLOUD_STEP);
        this.cloudB = make(this.cloudB, (k + 1) * CLOUD_STEP);
      }
      this.cloudK = k;
    }
    return t / CLOUD_STEP - k;
  }

  /** Where the camera is and which way it looks, from lat/lon/altitude/tilt. */
  static frame(cam: EarthCamera) {
    const P = dir(cam.lat, cam.lon);
    const N: Vec3 = [-Math.sin(cam.lat) * Math.sin(cam.lon), Math.cos(cam.lat), -Math.sin(cam.lat) * Math.cos(cam.lon)];
    const C: Vec3 = [
      P[0] + cam.alt * (Math.cos(cam.tilt) * P[0] - Math.sin(cam.tilt) * N[0]),
      P[1] + cam.alt * (Math.cos(cam.tilt) * P[1] - Math.sin(cam.tilt) * N[1]),
      P[2] + cam.alt * (Math.cos(cam.tilt) * P[2] - Math.sin(cam.tilt) * N[2]),
    ];
    const F = norm(sub(P, C));
    const R = norm(cross(F, N));
    const U = cross(R, F);
    return { C, F, R, U };
  }

  draw(w: number, h: number, cam: EarthCamera, look: EarthLook): RenderTarget {
    const gl = this.gl;
    this.target = ensureTarget(gl, this.target, w, h);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.target.framebuffer);
    gl.viewport(0, 0, w, h);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (!this.ready) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      return this.target;
    }
    const cloudF = look.clouds > 0.001 ? this.updateClouds(look.cloudTime) : 0;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.target.framebuffer);
    gl.viewport(0, 0, w, h);
    const { C, F, R, U } = GlobeRenderer.frame(cam);
    const fy = 1 / Math.tan(FOV / 2);
    const fx = (fy * h) / w;
    const focalPx = (fy * h) / 2;
    const dc = len(C);
    const Chat = scale(C, 1 / dc);
    const horizon = Math.acos(Math.min(1, 1 / dc));
    const near = Math.max(1e-7, (dc - 1) * 0.5);
    const far = dc + 1.5;

    // ---- pick the patches ----
    const leaves: Leaf[] = [];
    const visit = (z: number, x: number, y: number) => {
      const b = this.bound(z, x, y);
      const toC = Math.acos(Math.max(-1, Math.min(1, dot(b.center, Chat))));
      if (toC - b.ang > horizon) return; // round the back
      const rel = sub(b.center, C);
      const cs: Vec3 = [dot(R, rel), dot(U, rel), dot(F, rel)];
      const r = b.rho;
      // Outside the view (bounding sphere against the four sides and behind).
      if (cs[2] < -r) return;
      const side = (nx: number, ny: number) => (nx * cs[0] + ny * cs[1] - cs[2]) / Math.hypot(nx, ny, 1) > r;
      if (side(fx, 0) || side(-fx, 0) || side(0, fy) || side(0, -fy)) return;
      const dist = Math.max(len(rel) - r, 1e-7);
      // Seen edge-on near the rim, a patch needs less detail.
      const facing = Math.max(0.25, dot(b.center, norm(sub(C, b.center))));
      const px = ((2 * r) / dist) * focalPx * facing;
      if (z < MIN_GEO_Z || (z < MAX_GEO_Z && px > SPLIT_PX && leaves.length < 900)) {
        for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) visit(z + 1, x * 2 + dx, y * 2 + dy);
        return;
      }
      leaves.push({ z, x, y, dist });
    };
    visit(0, 0, 0);

    // ---- draw them ----
    const store = this.store;
    const frame = store.frame;
    const now = performance.now();
    this.fading = false;
    this.usedDayTiles = false;
    let maxZ = 0;
    gl.useProgram(this.tileProg);
    gl.enable(gl.CULL_FACE);
    gl.frontFace(gl.CW);
    gl.cullFace(gl.BACK);
    gl.uniform3fv(this.u("uR"), R);
    gl.uniform3fv(this.u("uU"), U);
    gl.uniform3fv(this.u("uF"), F);
    gl.uniform2f(this.u("uProj"), fx, fy);
    gl.uniform2f(this.u("uNF"), near, far);
    gl.uniform1i(this.u("uMode"), look.mode === "day" ? 0 : look.mode === "night" ? 1 : 2);
    gl.uniform3fv(this.u("uSun"), look.sun);
    gl.uniform1f(this.u("uLights"), look.lights);
    gl.uniform1f(this.u("uClouds"), look.clouds);
    gl.uniform1f(this.u("uCloudF"), cloudF);
    gl.uniform1f(this.u("uCloudRot"), look.cloudTime * 0.0035);
    gl.uniform1i(this.u("uCA"), 4);
    gl.uniform1i(this.u("uCB"), 5);
    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_2D, this.cloudA?.texture ?? null);
    gl.activeTexture(gl.TEXTURE5);
    gl.bindTexture(gl.TEXTURE_2D, this.cloudB?.texture ?? null);
    gl.uniform1f(this.u("uAtmo"), look.atmosphere);
    gl.uniform1i(this.u("uDA"), 0);
    gl.uniform1i(this.u("uDB"), 1);
    gl.uniform1i(this.u("uNA"), 2);
    gl.uniform1i(this.u("uNB"), 3);
    const needDay = look.mode !== "night";
    gl.uniform1f(this.u("uNMag"), 0);
    const needNight = look.mode !== "day";

    // Bind a layer's picture pair for one patch; returns nothing (sets uniforms).
    const layer = (name: LayerName, z: number, x: number, y: number, dist: number, unitA: number, rA: string, rB: string, fadeU: string, need: boolean) => {
      const base = name === "day" ? this.baseDay : this.baseNight;
      const setBase = (unit: number, r: string) => {
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, base);
        gl.uniform4f(this.u(r), 1, 0, 0, 1);
      };
      if (!need) {
        setBase(unitA, rA);
        setBase(unitA + 1, rB);
        gl.uniform1f(this.u(fadeU), 1);
        return;
      }
      const top = Math.min(z, LAYER_MAX_Z[name]);
      const prio = top * 100 + Math.min(99, dist * 40);
      store.want(name, top, x >> (z - top), y >> (z - top), prio);
      if (top >= 3) store.want(name, top - 3, x >> (z - top + 3), y >> (z - top + 3), prio - 300);
      let A: Tile | null = null;
      for (let k = top; k >= 0 && !A; k--) A = store.ready(name, k, x >> (z - k), y >> (z - k));
      let B: Tile | null = null;
      let fade = 1;
      if (A) {
        fade = Math.min(1, (now - A.readyAt) / (FADE_S * 1000));
        if (fade < 1) {
          this.fading = true;
          for (let k = A.z - 1; k >= 0 && !B; k--) B = store.ready(name, k, x >> (z - k), y >> (z - k));
        }
        if (name === "day") this.usedDayTiles = true;
      }
      const bind = (t: Tile | null, unit: number, r: string) => {
        if (!t) return setBase(unit, r);
        gl.activeTexture(gl.TEXTURE0 + unit);
        const s = 2 ** (t.z - z);
        // Night lights magnified far: the copy with its neighbours' border (no seams).
        const pad = name === "night" && z - t.z >= 2 ? store.padded(t, prio + 50) : null;
        if (pad) {
          const k = 256 / (256 + 2 * PAD);
          gl.bindTexture(gl.TEXTURE_2D, pad);
          gl.uniform4f(this.u(r), s * k, (x * s - t.x) * k + PAD / (256 + 2 * PAD), (y * s - t.y) * k + PAD / (256 + 2 * PAD), 0);
          return;
        }
        gl.bindTexture(gl.TEXTURE_2D, t.tex);
        gl.uniform4f(this.u(r), s, x * s - t.x, y * s - t.y, 0);
      };
      bind(A, unitA, rA);
      bind(fade < 1 ? B : A, unitA + 1, rB);
      gl.uniform1f(this.u(fadeU), A ? fade : 1);
    };

    for (const lf of leaves) {
      maxZ = Math.max(maxZ, lf.z);
      // Night lights past ~4x their own detail take their shape from the day picture.
      const mag = look.mode === "day" ? 0 : Math.max(0, Math.min(1, (lf.z - LAYER_MAX_Z.night - 1) / 3));
      gl.uniform1f(this.u("uNMag"), mag);
      layer("day", lf.z, lf.x, lf.y, lf.dist, 0, "uDRA", "uDRB", "uDFade", needDay || mag > 0);
      layer("night", lf.z, lf.x, lf.y, lf.dist, 2, "uNRA", "uNRB", "uNFade", needNight);
      const m = this.mesh(lf.z, lf.x, lf.y, frame);
      gl.uniform3f(this.u("uOff"), m.center[0] - C[0], m.center[1] - C[1], m.center[2] - C[2]);
      gl.bindVertexArray(m.vao);
      gl.drawElements(gl.TRIANGLES, SEG * SEG * 6, gl.UNSIGNED_SHORT, 0);
    }
    // The poles past the tiles: the whole-planet maps only.
    for (const [unit, tex, r] of [
      [0, this.baseDay, "uDRA"],
      [1, this.baseDay, "uDRB"],
      [2, this.baseNight, "uNRA"],
      [3, this.baseNight, "uNRB"],
    ] as const) {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform4f(this.u(r), 1, 0, 0, 1);
    }
    gl.uniform1f(this.u("uDFade"), 1);
    gl.uniform1f(this.u("uNFade"), 1);
    gl.uniform1f(this.u("uNMag"), 0);
    for (const m of this.caps) {
      if (Math.acos(Math.max(-1, Math.min(1, dot(m.center, Chat)))) - 0.09 > horizon) continue;
      gl.uniform3f(this.u("uOff"), m.center[0] - C[0], m.center[1] - C[1], m.center[2] - C[2]);
      gl.bindVertexArray(m.vao);
      gl.drawElements(gl.TRIANGLES, this.capCount, gl.UNSIGNED_SHORT, 0);
    }
    gl.bindVertexArray(null);
    gl.disable(gl.CULL_FACE);
    gl.frontFace(gl.CCW);
    for (let u = 5; u >= 0; u--) {
      gl.activeTexture(gl.TEXTURE0 + u);
      gl.bindTexture(gl.TEXTURE_2D, null);
    }

    // ---- atmosphere, added on top ----
    if (look.atmosphere > 0.001) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      this.atmo.draw(
        gl,
        {},
        { uC: C, uR: R, uU: U, uF: F, uProj: [fx, fy], uSun: look.sun, uMode: look.mode === "day" ? 0 : look.mode === "night" ? 1 : 2, uAtmo: look.atmosphere },
        this.target,
      );
      gl.disable(gl.BLEND);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    store.endFrame();
    this.trimMeshes(frame);
    this.stats = { leaves: leaves.length, maxZ, textures: store.textures };
    return this.target;
  }

  private trimMeshes(frame: number) {
    if (this.meshes.size < 1500) return;
    for (const [k, m] of this.meshes) {
      if (m.used >= frame - 1) continue;
      this.gl.deleteVertexArray(m.vao);
      this.gl.deleteBuffer(m.buf);
      this.meshes.delete(k);
      if (this.meshes.size < 1100) break;
    }
  }

  dispose() {
    const gl = this.gl;
    this.store.dispose();
    for (const m of [...this.meshes.values(), ...this.caps]) {
      gl.deleteVertexArray(m.vao);
      gl.deleteBuffer(m.buf);
    }
    this.meshes.clear();
    gl.deleteBuffer(this.ibo);
    gl.deleteBuffer(this.capIbo);
    gl.deleteProgram(this.tileProg);
    this.atmo.dispose(gl);
    this.cloudGen.dispose(gl);
    deleteTarget(gl, this.cloudA);
    deleteTarget(gl, this.cloudB);
    if (this.baseDay) gl.deleteTexture(this.baseDay);
    if (this.baseNight) gl.deleteTexture(this.baseNight);
    deleteTarget(gl, this.target);
  }
}
