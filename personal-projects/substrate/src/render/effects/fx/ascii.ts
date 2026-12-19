// ASCII: the media redrawn as characters, one per cell, picked by brightness.
//
// Characters are measured (ink per cell, glyphAtlas.ts) and sorted, so any set, custom ones
// too, maps dark → bright. Cycling (v0.11): each cell keeps flipping among the
// cycle_neighbors characters closest in coverage to its own, so the image keeps its
// brightness but every character is alive. All on the GPU: a small lookup texture holds,
// per character, where its window of neighbours starts; the shader picks one per cell per
// time slot from a hash. cycle_sync 0 = every cell on its own timing, 1 = all flip together.
import { FullscreenPass } from "../../gl";
import { createGlyphAtlas, type GlyphAtlas } from "../lib/glyphAtlas";
import { HEADER, hexToRgb, num, opt } from "../lib/simple";
import type { EffectDef, Params } from "../types";

export const CHARSETS: Record<string, string> = {
  classic: " .:-=+ixzYX0$#@",
  blocks: " ░▒▓█",
  binary: " 01",
  katakana: " ･ｰｼﾂｯﾉﾝｿｸｦｱｲｳｴｵｶｷｹｺｻｽｾﾀﾁﾃﾄﾅﾆﾇﾈﾊﾋﾌﾍﾎﾏﾐﾑﾒﾓﾔﾕﾖﾗﾘﾙﾚﾛﾜ",
};
const FONTS: Record<string, string> = {
  share_tech_mono: `"Share Tech Mono", monospace`,
  consolas: `Consolas, monospace`,
  cascadia_mono: `"Cascadia Mono", Consolas, monospace`,
  courier_new: `"Courier New", monospace`,
  thuast: `Thuast, monospace`,
};
const MODES = ["source", "single", "grayscale"] as const;
const BACKGROUNDS = ["black", "dimmed_source", "transparent"] as const;

const FRAG = /* glsl */ `
uniform sampler2D u_atlas;
uniform float u_count;
uniform vec2 u_cell;
uniform float u_bright, u_contrast, u_gamma, u_invert, u_thresh, u_mode, u_bg, u_bgDim;
uniform vec3 u_color;
uniform sampler2D u_win;
uniform float u_cycle, u_neighbors, u_speed, u_sync;
vec3 adjust(vec3 c) {
  c = clamp((c - 0.5) * u_contrast + 0.5 + u_bright, 0.0, 1.0);
  return pow(c, vec3(1.0 / max(u_gamma, 0.01)));
}
void main() {
  vec2 px = v_uv * u_res;
  vec2 cell = floor(px / u_cell);
  vec3 c = adjust(cellColor(cell, u_cell));
  float l = luma(c);
  if (u_invert > 0.5) l = 1.0 - l;
  vec3 here = texture(u_input, v_uv).rgb;
  vec3 bg = u_bg < 0.5 ? vec3(0.0) : (u_bg < 1.5 ? here * u_bgDim : here);
  float ink = 0.0;
  if (l >= u_thresh) {
    float index = floor(clamp(l, 0.0, 1.0) * (u_count - 1.0) + 0.5);
    // Blank cells stay blank: dark areas don't sparkle.
    if (u_cycle > 0.5 && index > 0.5) {
      float start = texelFetch(u_win, ivec2(int(index), 0), 0).r;
      float own = hash12(cell + 17.3);
      float rate = u_speed * mix(0.6 + 0.8 * hash12(cell * 1.31 + 5.7), 1.0, u_sync);
      float slot = mod(floor(u_time * rate + own * (1.0 - u_sync)), 4096.0);
      float pick = floor(hash12(cell * 0.773 + vec2(slot * 1.618, slot * 0.414)) * u_neighbors);
      index = start + min(pick, u_neighbors - 1.0);
    }
    vec2 local = fract(px / u_cell);
    // Sample with the smooth gradient of the cell grid, not of fract(): at cell edges fract()
    // jumps, which would pick the tiniest mip (the whole set blurred) and draw faint seams.
    vec2 g = px / u_cell;
    vec2 scale = vec2(1.0 / u_count, 1.0);
    ink = textureGrad(u_atlas, vec2((index + local.x) / u_count, local.y), dFdx(g) * scale, dFdy(g) * scale).r;
  }
  // Source colours keep their hue but are lifted, since the glyph itself already shows brightness.
  float peak = max(c.r, max(c.g, c.b));
  vec3 lifted = c / max(peak, 0.001) * pow(peak, 0.35);
  vec3 fg = u_mode < 0.5 ? lifted : (u_mode < 1.5 ? u_color : vec3(l));
  o = vec4(mix(bg, fg, ink), 1.0);
}`;

const ascii: EffectDef = {
  id: "ascii",
  name: "ascii",
  order: 10,
  params: [
    { key: "cell_size", type: "range", min: 3, max: 40, step: 1, default: 8, unit: "px" },
    { key: "cell_aspect", type: "range", min: 1, max: 2.5, step: 0.05, default: 1.6 },
    { key: "charset", type: "select", options: [...Object.keys(CHARSETS), "custom"], default: "classic" },
    { key: "custom_chars", type: "text", default: " .:*#@", when: (p) => p.charset === "custom" },
    { key: "font", type: "select", options: Object.keys(FONTS), default: "share_tech_mono" },
    { key: "color_mode", type: "select", options: [...MODES], default: "source" },
    { key: "color", type: "color", default: "#ffffff", when: (p) => p.color_mode === "single" },
    { key: "brightness", type: "range", min: -1, max: 1, step: 0.01, default: 0 },
    { key: "contrast", type: "range", min: 0, max: 3, step: 0.01, default: 1 },
    { key: "gamma", type: "range", min: 0.2, max: 3, step: 0.01, default: 1 },
    { key: "invert", type: "toggle", default: false },
    { key: "dark_threshold", type: "range", min: 0, max: 1, step: 0.01, default: 0.04 },
    { key: "background", type: "select", options: [...BACKGROUNDS], default: "black" },
    { key: "bg_dim", type: "range", min: 0, max: 1, step: 0.01, default: 0.25, when: (p) => p.background === "dimmed_source" },
    { key: "cycle", type: "toggle", default: false },
    { key: "cycle_neighbors", type: "range", min: 2, max: 12, step: 1, default: 5, when: (p) => !!p.cycle },
    { key: "cycle_speed", type: "range", min: 0.1, max: 20, step: 0.1, default: 4, unit: "/s", when: (p) => !!p.cycle },
    { key: "cycle_sync", type: "range", min: 0, max: 1, step: 0.01, default: 0, when: (p) => !!p.cycle },
  ],
  create(gl) {
    const pass = new FullscreenPass(gl, HEADER + FRAG);
    let atlas: GlyphAtlas | null = null;
    // Per character: the first of its window of nearest-coverage neighbours.
    const win = gl.createTexture()!;
    let winKey = "";
    let key = "";
    const loading = new Set<string>();
    const ensureAtlas = (p: Params, invalidate: () => void) => {
      const chars = p.charset === "custom" ? String(p.custom_chars || " .") : CHARSETS[String(p.charset)] ?? CHARSETS.classic;
      const family = FONTS[String(p.font)] ?? FONTS.share_tech_mono;
      const aspect = Math.round(num(p, "cell_aspect") * 20) / 20 || 1.6;
      const k = `${chars}|${family}|${aspect}`;
      if (k === key && atlas) return atlas;
      // Webfonts load on first use: draw with what's there now, redraw once the font is ready.
      const first = family.split(",")[0];
      if (!loading.has(first) && !document.fonts.check(`40px ${first}`, chars)) {
        loading.add(first);
        void document.fonts.load(`40px ${first}`, chars).then(() => {
          key = "";
          invalidate();
        });
      }
      atlas?.dispose(gl);
      atlas = createGlyphAtlas(gl, { chars, family, aspect });
      key = k;
      return atlas;
    };
    const ensureWindows = (a: GlyphAtlas, n: number) => {
      const k = `${key}|${n}`;
      if (k === winKey) return;
      winKey = k;
      const starts = new Float32Array(a.count);
      const c = a.coverage;
      for (let i = 0; i < a.count; i++) {
        // Grow from the character itself toward whichever side is closer in coverage.
        let lo = i;
        let hi = i;
        while (hi - lo + 1 < n) {
          if (lo === 0) hi++;
          else if (hi === a.count - 1) lo--;
          else if (c[i] - c[lo - 1] <= c[hi + 1] - c[i]) lo--;
          else hi++;
        }
        starts[i] = lo;
      }
      gl.bindTexture(gl.TEXTURE_2D, win);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, a.count, 1, 0, gl.RED, gl.FLOAT, starts);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.bindTexture(gl.TEXTURE_2D, null);
    };
    return {
      animated: (p) => !!p.cycle && num(p, "cycle_speed") > 0,
      render(g, ctx, p) {
        const a = ensureAtlas(p, ctx.invalidate);
        const n = Math.max(1, Math.min(a.count, Math.round(num(p, "cycle_neighbors") || 5)));
        ensureWindows(a, n);
        const w = Math.max(2, num(p, "cell_size")) * ctx.dpr;
        pass.draw(
          g,
          { u_input: ctx.input, u_atlas: a.texture, u_win: win },
          {
            u_res: [ctx.output.width, ctx.output.height],
            u_count: a.count,
            u_cell: [w, w * (num(p, "cell_aspect") || 1.6)],
            u_bright: num(p, "brightness"),
            u_contrast: num(p, "contrast"),
            u_gamma: num(p, "gamma") || 1,
            u_invert: p.invert ? 1 : 0,
            u_thresh: num(p, "dark_threshold"),
            u_mode: opt(p, "color_mode", MODES),
            u_bg: opt(p, "background", BACKGROUNDS),
            u_bgDim: num(p, "bg_dim"),
            u_color: hexToRgb(String(p.color)),
            u_time: ctx.frame.time,
            u_cycle: p.cycle ? 1 : 0,
            u_neighbors: n,
            u_speed: num(p, "cycle_speed"),
            u_sync: num(p, "cycle_sync"),
          },
          ctx.output,
        );
      },
      dispose(g) {
        pass.dispose(g);
        atlas?.dispose(g);
        g.deleteTexture(win);
      },
    };
  },
};

export default ascii;
