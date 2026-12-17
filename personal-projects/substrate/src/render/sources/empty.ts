import type { Source } from "../types";

/** No media chosen yet: plain black. */
export class EmptySource implements Source {
  readonly kind = "empty" as const;
  readonly animated = false;
  width = 1;
  height = 1;
  private tex: WebGLTexture | null = null;

  async init(gl: WebGL2RenderingContext) {
    this.tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
    gl.bindTexture(gl.TEXTURE_2D, null);
  }
  texture() {
    return this.tex;
  }
  setPaused() {}
  dispose(gl: WebGL2RenderingContext) {
    gl.deleteTexture(this.tex);
  }
}
