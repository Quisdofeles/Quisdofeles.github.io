// Fit pass: places the source into the viewport according to the fit mode.
import type { FitMode } from "../bridge";
import { FullscreenPass } from "./gl";
import type { RenderTarget } from "./types";

const MODES: Record<FitMode, number> = { fill: 0, fit: 1, stretch: 2 };

const FRAG = /* glsl */ `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;
uniform sampler2D u_src;
uniform vec2 u_srcSize;
uniform vec2 u_dstSize;
uniform float u_mode;

vec2 mapUV(float scale) {
  return (v_uv - 0.5) * u_dstSize / (u_srcSize * scale) + 0.5;
}
bool inside(vec2 uv) { return all(greaterThanEqual(uv, vec2(0.0))) && all(lessThanEqual(uv, vec2(1.0))); }

void main() {
  float fillScale = max(u_dstSize.x / u_srcSize.x, u_dstSize.y / u_srcSize.y);
  float fitScale = min(u_dstSize.x / u_srcSize.x, u_dstSize.y / u_srcSize.y);
  vec4 bg = vec4(0.0, 0.0, 0.0, 1.0);
  vec2 uv;
  if (u_mode < 0.5) {            // fill: cover the viewport, trim overflow
    uv = mapUV(fillScale);
  } else if (u_mode < 1.5) {     // fit: whole media, dark bars
    uv = mapUV(fitScale);
  } else {                       // stretch to the viewport (in span mode: across every monitor)
    uv = v_uv;
  }
  outColor = inside(uv) ? vec4(texture(u_src, uv).rgb, 1.0) : bg;
}`;

export class FitPass {
  private pass: FullscreenPass;
  constructor(gl: WebGL2RenderingContext) {
    this.pass = new FullscreenPass(gl, FRAG);
  }
  draw(
    gl: WebGL2RenderingContext,
    src: WebGLTexture,
    srcW: number,
    srcH: number,
    mode: FitMode,
    out: RenderTarget,
  ) {
    this.pass.draw(
      gl,
      { u_src: src },
      { u_srcSize: [Math.max(srcW, 1), Math.max(srcH, 1)], u_dstSize: [out.width, out.height], u_mode: MODES[mode] },
      out,
    );
  }
  dispose(gl: WebGL2RenderingContext) {
    this.pass.dispose(gl);
  }
}

export const FIT_MODES: { id: FitMode; name: string }[] = [
  { id: "fill", name: "Fill" },
  { id: "fit", name: "Fit" },
  { id: "stretch", name: "Stretch" },
];
