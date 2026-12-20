// Contracts for everything that draws in Substrate.
//
// Per viewport, every frame:
//
//   Source (image / video / shader / scene / model)  → texture
//      │  Fit pass (fill, fit, stretch) → viewport-sized "scene"
//      ▼
//   Effect preset = stack of layers (./effects/stack.ts)  → "composition" result
//      │
//      ▼
//   Transitions (./transitions/): the outgoing composition through its exit, over the
//   incoming one through its entrance, over black → screen
//
// Effects and transitions are independent: any transition works with any effect, because a
// transition only ever sees a finished composition (it may animate the effect's settings).

export interface FrameInfo {
  /** Seconds since the viewport started (excludes paused time). */
  time: number;
  /** Seconds since the previous frame. */
  dt: number;
  frame: number;
  /** Viewport size in device pixels. */
  width: number;
  height: number;
  /** Pointer position in viewport device pixels (origin bottom-left), or -1 if outside. */
  mouseX: number;
  mouseY: number;
}

/** An offscreen colour buffer. */
export interface RenderTarget {
  framebuffer: WebGLFramebuffer;
  texture: WebGLTexture;
  width: number;
  height: number;
}

export type MediaKind = "image" | "video" | "shader" | "scene" | "model";

/** Something that produces pixels: an image, a playing video, a shader, a JS scene. */
export interface Source {
  readonly kind: MediaKind | "empty";
  /** Needs a new frame every display refresh (shaders, scenes). */
  readonly animated: boolean;
  /** Native size of the content in pixels (0 until known). */
  width: number;
  height: number;
  /** Set by the viewport when the fit mode needs mipmaps (blurred backdrop). */
  mipmaps?: boolean;
  /** Load and create GPU resources. `requestFrame` asks the viewport to redraw (e.g. new video frame). */
  init(gl: WebGL2RenderingContext, requestFrame: () => void): Promise<void>;
  /** Bring the texture up to date for this frame and return it (null = nothing to show yet). */
  texture(gl: WebGL2RenderingContext, frame: FrameInfo): WebGLTexture | null;
  /** Viewport paused/resumed (stop video decoding etc.). */
  setPaused(paused: boolean): void;
  dispose(gl: WebGL2RenderingContext): void;
}
