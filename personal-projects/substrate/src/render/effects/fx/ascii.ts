// ASCII: the media redrawn as characters, one per cell, picked by brightness.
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
    vec2 local = fract(px / u_cell);
    ink = texture(u_atlas, vec2((index + local.x) / u_count, local.y)).r;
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
  ],
  create(gl) {
    const pass = new FullscreenPass(gl, HEADER + FRAG);
    let atlas: GlyphAtlas | null = null;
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
    return {
      render(g, ctx, p) {
        const a = ensureAtlas(p, ctx.invalidate);
        const w = Math.max(2, num(p, "cell_size")) * ctx.dpr;
        pass.draw(
          g,
          { u_input: ctx.input, u_atlas: a.texture },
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
          },
          ctx.output,
        );
      },
      dispose(g) {
        pass.dispose(g);
        atlas?.dispose(g);
      },
    };
  },
};

export default ascii;
