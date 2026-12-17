// WebGL2 helpers shared by sources, effects and transitions.
import type { RenderTarget } from "./types";

export function createContext(canvas: HTMLCanvasElement): WebGL2RenderingContext {
  const gl = canvas.getContext("webgl2", {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    premultipliedAlpha: false,
    preserveDrawingBuffer: false,
    powerPreference: "default",
  });
  if (!gl) throw new Error("WebGL2 is not available");
  return gl;
}

export function compileProgram(gl: WebGL2RenderingContext, vertexSrc: string, fragmentSrc: string): WebGLProgram {
  const compile = (type: number, src: string) => {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, src);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(shader);
      gl.deleteShader(shader);
      throw new Error(`Shader compile failed: ${log}`);
    }
    return shader;
  };
  const vs = compile(gl.VERTEX_SHADER, vertexSrc);
  const fs = compile(gl.FRAGMENT_SHADER, fragmentSrc);
  const program = gl.createProgram()!;
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error(`Program link failed: ${gl.getProgramInfoLog(program)}`);
  }
  return program;
}

/** Full-screen triangle, no vertex buffers. Gives `v_uv` in 0..1. */
export const FULLSCREEN_VERT = /* glsl */ `#version 300 es
out vec2 v_uv;
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  v_uv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

export function createTarget(gl: WebGL2RenderingContext, width: number, height: number): RenderTarget {
  const texture = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  setSampling(gl, gl.LINEAR);
  const framebuffer = gl.createFramebuffer()!;
  gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.bindTexture(gl.TEXTURE_2D, null);
  return { framebuffer, texture, width, height };
}

export function deleteTarget(gl: WebGL2RenderingContext, t: RenderTarget | null | undefined) {
  if (!t) return;
  gl.deleteFramebuffer(t.framebuffer);
  gl.deleteTexture(t.texture);
}

/** Make sure `t` exists at the given size (recreates on resize). */
export function ensureTarget(
  gl: WebGL2RenderingContext,
  t: RenderTarget | null,
  width: number,
  height: number,
): RenderTarget {
  if (t && t.width === width && t.height === height) return t;
  deleteTarget(gl, t);
  return createTarget(gl, width, height);
}

export function setSampling(gl: WebGL2RenderingContext, filter: number, wrap = gl.CLAMP_TO_EDGE) {
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter === gl.LINEAR_MIPMAP_LINEAR ? gl.LINEAR : filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
}

/** Upload an image/video/canvas into a texture (flipped so v=0 is the bottom, like render targets). */
export function uploadTexture(
  gl: WebGL2RenderingContext,
  texture: WebGLTexture,
  source: TexImageSource,
  mipmaps = false,
) {
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, source);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  if (mipmaps) {
    gl.generateMipmap(gl.TEXTURE_2D);
    setSampling(gl, gl.LINEAR_MIPMAP_LINEAR);
  } else {
    setSampling(gl, gl.LINEAR);
  }
  gl.bindTexture(gl.TEXTURE_2D, null);
}

type Uniform = number | boolean | number[] | Float32Array;

/**
 * A full-screen shader pass: the building block for effects and transitions.
 *
 *   const pass = new FullscreenPass(gl, `#version 300 es
 *     precision highp float; in vec2 v_uv; out vec4 o;
 *     uniform sampler2D u_input; void main() { o = texture(u_input, v_uv); }`);
 *   pass.draw(gl, { u_input: tex }, { u_time: 1.5 }, outputTarget);
 */
export class FullscreenPass {
  readonly program: WebGLProgram;
  private vao: WebGLVertexArrayObject;
  private locations = new Map<string, WebGLUniformLocation | null>();

  constructor(gl: WebGL2RenderingContext, fragmentSrc: string, vertexSrc = FULLSCREEN_VERT) {
    this.program = compileProgram(gl, vertexSrc, fragmentSrc);
    this.vao = gl.createVertexArray()!;
  }

  private loc(gl: WebGL2RenderingContext, name: string) {
    if (!this.locations.has(name)) this.locations.set(name, gl.getUniformLocation(this.program, name));
    return this.locations.get(name)!;
  }

  /**
   * Draw into `output` (a target) or, if null, into whatever framebuffer/viewport is bound
   * (the caller has set up the screen viewport).
   */
  draw(
    gl: WebGL2RenderingContext,
    textures: Record<string, WebGLTexture | null>,
    uniforms: Record<string, Uniform>,
    output: RenderTarget | null,
  ) {
    if (output) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, output.framebuffer);
      gl.viewport(0, 0, output.width, output.height);
    }
    gl.useProgram(this.program);
    let unit = 0;
    for (const [name, tex] of Object.entries(textures)) {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform1i(this.loc(gl, name), unit);
      unit++;
    }
    for (const [name, v] of Object.entries(uniforms)) {
      const l = this.loc(gl, name);
      if (!l) continue;
      if (typeof v === "number") gl.uniform1f(l, v);
      else if (typeof v === "boolean") gl.uniform1i(l, v ? 1 : 0);
      else if (v.length === 2) gl.uniform2fv(l, v);
      else if (v.length === 3) gl.uniform3fv(l, v);
      else if (v.length === 4) gl.uniform4fv(l, v);
    }
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
  }

  dispose(gl: WebGL2RenderingContext) {
    gl.deleteProgram(this.program);
    gl.deleteVertexArray(this.vao);
  }
}
