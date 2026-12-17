import { uploadTexture } from "../gl";
import type { Source } from "../types";

export class ImageSource implements Source {
  readonly kind = "image" as const;
  readonly animated = false;
  width = 0;
  height = 0;
  private tex: WebGLTexture | null = null;

  constructor(private url: string) {}

  async init(gl: WebGL2RenderingContext) {
    const img = new Image();
    img.decoding = "async";
    img.crossOrigin = "anonymous"; // media comes from the asset protocol (another origin)
    img.src = this.url;
    await img.decode();
    this.width = img.naturalWidth;
    this.height = img.naturalHeight;
    this.tex = gl.createTexture()!;
    // Mipmaps: smooth downscaling and the blurred backdrop of "fit + blur".
    uploadTexture(gl, this.tex, img, true);
  }

  texture() {
    return this.tex;
  }
  setPaused() {}
  dispose(gl: WebGL2RenderingContext) {
    gl.deleteTexture(this.tex);
  }
}
