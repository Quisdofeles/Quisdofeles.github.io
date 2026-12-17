// Contracts for everything that will draw into the Substrate pipeline.
//
//   Layers  (visual sources: shaders, Three.js scenes, video textures)
//      │  drawn in order into the "scene" target
//      ▼
//   Effects (GPU post-processing stack: ASCII filters, colour, blur, ...)
//      │  each reads the previous result and writes the next (ping-pong)
//      ▼
//   Screen
//
// Nothing is registered yet, so the pipeline just clears to black once.

export interface FrameInfo {
  /** Seconds since the pipeline started (excludes paused time). */
  time: number;
  /** Seconds since the previous frame. */
  dt: number;
  /** Frame counter. */
  frame: number;
  /** Drawing-buffer size in physical pixels. */
  width: number;
  height: number;
}

/** An offscreen colour buffer that a layer or effect can draw into. */
export interface RenderTarget {
  framebuffer: WebGLFramebuffer;
  texture: WebGLTexture;
  width: number;
  height: number;
}

interface Stage {
  /** Short name, for debugging and future settings UI. */
  readonly name: string;
  /** True if this stage changes over time and needs continuous frames. */
  readonly animated: boolean;
  /** Called once with a fresh context (and again after a GPU context loss). */
  init(gl: WebGL2RenderingContext): void | Promise<void>;
  /** Drawing-buffer size changed. */
  resize?(width: number, height: number): void;
  /** Free GPU resources. */
  dispose(): void;
}

/** A visual source. Draws into `target` (null = the screen). */
export interface Layer extends Stage {
  render(gl: WebGL2RenderingContext, target: RenderTarget | null, frame: FrameInfo): void;
}

/** A post-processing pass. Reads `input`, writes to `output` (null = the screen). */
export interface Effect extends Stage {
  enabled: boolean;
  apply(
    gl: WebGL2RenderingContext,
    input: WebGLTexture,
    output: RenderTarget | null,
    frame: FrameInfo,
  ): void;
}
