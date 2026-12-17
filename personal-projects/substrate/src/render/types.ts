// Contracts for everything that draws in Substrate.
//
// Per viewport, every frame:
//
//   Source (image / video / shader / scene)  → texture
//      │  Fit pass (fill, fit, fit+blur, stretch, original) → viewport-sized "scene"
//      ▼
//   Effect preset = stack of Passes (ASCII, LED matrix, ...) → "composition" result
//      │
//      ▼
//   Transition (outgoing composition, incoming composition, progress) → screen
//
// Effects and transitions are independent: any transition works with any effect,
// because a transition only ever sees two finished composition textures.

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

export type MediaKind = "image" | "video" | "shader" | "scene";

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

/** Context handed to each effect pass. */
export interface PassContext {
  /** Output of the previous pass (or the fitted source for the first pass). */
  input: WebGLTexture;
  /** The fitted source, untouched: lets later passes composite with the original (glow etc.). */
  source: WebGLTexture;
  output: RenderTarget;
  frame: FrameInfo;
}

/** One GPU shader pass in an effect stack. */
export interface Pass {
  readonly name: string;
  /** Changes over time on its own (needs continuous frames even for a still image). */
  readonly animated: boolean;
  init(gl: WebGL2RenderingContext): void | Promise<void>;
  resize?(width: number, height: number): void;
  render(gl: WebGL2RenderingContext, ctx: PassContext): void;
  dispose(gl: WebGL2RenderingContext): void;
}

/** An effect the user can pick: a named stack of passes. */
export interface EffectPreset {
  id: string;
  name: string;
  description?: string;
  create(): Pass[];
}

/** Context handed to a transition each frame. */
export interface TransitionContext {
  /** Outgoing composition (null if there was nothing before). */
  from: WebGLTexture | null;
  /** Incoming composition. */
  to: WebGLTexture;
  /** 0 → 1 over the transition's duration. */
  progress: number;
  /** null = the screen (viewport already set up). */
  output: RenderTarget | null;
  frame: FrameInfo;
}

export interface TransitionInstance {
  render(gl: WebGL2RenderingContext, ctx: TransitionContext): void;
  dispose(gl: WebGL2RenderingContext): void;
}

/** A transition the user can pick. */
export interface TransitionDef {
  id: string;
  name: string;
  /** Milliseconds. 0 = instant cut. */
  duration: number;
  create(gl: WebGL2RenderingContext): TransitionInstance | Promise<TransitionInstance>;
}
