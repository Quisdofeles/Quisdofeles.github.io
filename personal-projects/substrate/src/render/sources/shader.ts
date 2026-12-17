import { FullscreenPass, ensureTarget, deleteTarget } from "../gl";
import type { FrameInfo, RenderTarget, Source } from "../types";

/** Wraps a Shadertoy-style `mainImage` so files from Shadertoy mostly work as-is. */
export const wrapShader = (body: string) => `#version 300 es
precision highp float;
uniform vec3 iResolution;
uniform float iTime;
uniform float iTimeDelta;
uniform int iFrame;
uniform vec4 iMouse;
out vec4 substrateOut;
${body}
void main() {
  vec4 color = vec4(0.0, 0.0, 0.0, 1.0);
  mainImage(color, gl_FragCoord.xy);
  substrateOut = vec4(color.rgb, 1.0);
}`;

/** A generative GLSL shader file, rendered at viewport resolution every frame. */
export class ShaderSource implements Source {
  readonly kind = "shader" as const;
  readonly animated = true;
  width = 0;
  height = 0;
  private pass: FullscreenPass | null = null;
  private target: RenderTarget | null = null;

  constructor(private url: string) {}

  async init(gl: WebGL2RenderingContext) {
    // Strip a byte-order mark (some Windows editors add one; GLSL rejects it).
    const code = (await (await fetch(this.url)).text()).replace(/^\uFEFF/, "");
    this.pass = new FullscreenPass(gl, wrapShader(code));
  }

  texture(gl: WebGL2RenderingContext, f: FrameInfo) {
    if (!this.pass) return null;
    this.width = f.width;
    this.height = f.height;
    this.target = ensureTarget(gl, this.target, f.width, f.height);
    // iFrame is an int uniform: set it directly (values stick to the program).
    const loc = gl.getUniformLocation(this.pass.program, "iFrame");
    if (loc) {
      gl.useProgram(this.pass.program);
      gl.uniform1i(loc, f.frame);
    }
    // Shadertoy's iMouse.xy is the pointer position in pixels.
    this.pass.draw(
      gl,
      {},
      {
        iResolution: [f.width, f.height, 1],
        iTime: f.time,
        iTimeDelta: f.dt,
        iMouse: [Math.max(f.mouseX, 0), Math.max(f.mouseY, 0), 0, 0],
      },
      this.target,
    );
    return this.target.texture;
  }

  setPaused() {}

  dispose(gl: WebGL2RenderingContext) {
    this.pass?.dispose(gl);
    deleteTarget(gl, this.target);
  }
}
