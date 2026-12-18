// The compositor: one GL canvas per window, one viewport per wallpaper area.
//
// Low-power rules (unchanged from v0.1):
// - Frames are drawn only on demand. A still image with a still effect is drawn once.
// - Videos request a frame only when they have a new frame (not every display refresh).
// - While paused, nothing is scheduled and videos stop decoding.
import type { FitMode } from "../bridge";
import { FitPass } from "./fit";
import { ensureTarget, deleteTarget, FullscreenPass } from "./gl";
import { EffectStack } from "./effects/stack";
import type { Layer } from "./effects/types";
import type { FrameInfo, RenderTarget, Source, TransitionDef, TransitionInstance } from "./types";

const COPY = /* glsl */ `#version 300 es
precision highp float; in vec2 v_uv; out vec4 o; uniform sampler2D u_input;
void main() { o = texture(u_input, v_uv); }`;

/** Media + fit + effect stack → one finished texture. */
export class Composition {
  readonly stack: EffectStack;
  /** The fitted media before effects (library previews run other presets on it). */
  scene: RenderTarget | null = null;
  ready = false;

  constructor(
    readonly source: Source,
    layers: Layer[],
    public fit: FitMode,
    requestFrame: () => void,
  ) {
    this.stack = new EffectStack(requestFrame);
    this.stack.setLayers(layers);
  }

  get animated() {
    return this.source.animated || this.stack.animated;
  }

  async init(gl: WebGL2RenderingContext, requestFrame: () => void) {
    await this.source.init(gl, requestFrame);
    this.ready = true;
  }

  render(gl: WebGL2RenderingContext, fit: FitPass, f: FrameInfo): WebGLTexture | null {
    if (!this.ready) return null;
    this.source.mipmaps = false;
    const src = this.source.texture(gl, f);
    if (!src) return null;
    const { width: w, height: h } = f;
    this.scene = ensureTarget(gl, this.scene, w, h);
    fit.draw(gl, src, this.source.width || w, this.source.height || h, this.fit, this.scene);
    return this.stack.render(gl, this.scene.texture, f, window.devicePixelRatio || 1);
  }

  setPaused(paused: boolean) {
    this.source.setPaused(paused);
  }

  dispose(gl: WebGL2RenderingContext) {
    this.source.dispose(gl);
    this.stack.dispose(gl);
    deleteTarget(gl, this.scene);
  }
}

/** A rectangle of the canvas showing one composition, with transitions between them. */
export class Viewport {
  /** Rect in device pixels, canvas coordinates (origin top-left). */
  rect = { x: 0, y: 0, width: 1, height: 1 };
  current: Composition | null = null;
  private incoming: Composition | null = null;
  private transition: TransitionInstance | null = null;
  private transitionDef: TransitionDef | null = null;
  private transitionStart = 0;
  private startedAt = performance.now();
  private frameCount = 0;
  private lastFrame = 0;
  private pausedAt = 0;
  private paused = false;
  private generation = 0;
  mouse = { x: -1, y: -1 };

  constructor(private renderer: Renderer) {}

  get busy() {
    return this.incoming !== null || (this.current?.animated ?? false);
  }

  /** Swap in new media, arriving with `def`. */
  async show(source: Source, layers: Layer[], fit: FitMode, def: TransitionDef) {
    const gl = this.renderer.gl;
    const gen = ++this.generation;
    const comp = new Composition(source, layers, fit, () => this.renderer.requestFrame());
    try {
      await comp.init(gl, () => this.renderer.requestFrame());
    } catch (err) {
      console.error("[substrate] media failed to load", err);
      comp.dispose(gl);
      return false;
    }
    if (gen !== this.generation) {
      comp.dispose(gl); // a newer choice arrived while this one was loading
      return false;
    }
    comp.setPaused(this.paused);
    // A transition already running? Finish it instantly, then start the new one.
    if (this.incoming) this.finishTransition();
    this.transition?.dispose(gl);
    this.transitionDef = def;
    this.transition = await def.create(gl);
    this.incoming = comp;
    this.transitionStart = performance.now();
    this.renderer.requestFrame();
    return true;
  }

  /** New effect layers, live (the mixer calls this on every change; no reload, no transition). */
  setLayers(layers: Layer[]) {
    this.layers = layers;
    this.current?.stack.setLayers(layers);
    this.incoming?.stack.setLayers(layers);
    this.renderer.requestFrame();
  }
  layers: Layer[] = [];

  /**
   * The current media through another preset, as a small picture (effect library cards).
   * Runs the stack once at full size (so cell sizes look right), then scales it down.
   */
  snapshot(layers: Layer[], width: number, height: number): HTMLCanvasElement | null {
    const scene = this.current?.scene;
    if (!scene) return null;
    const gl = this.renderer.gl;
    const stack = new EffectStack(() => {});
    stack.setLayers(layers);
    const f: FrameInfo = { time: 0, dt: 0, frame: 0, width: scene.width, height: scene.height, mouseX: -1, mouseY: -1 };
    let canvas: HTMLCanvasElement | null = null;
    let half: RenderTarget | null = null;
    let small: RenderTarget | null = null;
    try {
      const tex = stack.render(gl, scene.texture, f, window.devicePixelRatio || 1);
      // Two halving steps keep fine detail (ASCII glyphs) from turning into noise.
      half = ensureTarget(gl, null, width * 2, height * 2);
      small = ensureTarget(gl, null, width, height);
      this.renderer.copyInto(gl, tex, half);
      this.renderer.copyInto(gl, half.texture, small);
      const px = new Uint8Array(width * height * 4);
      gl.bindFramebuffer(gl.FRAMEBUFFER, small.framebuffer);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, px);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      const img = new ImageData(width, height);
      for (let y = 0; y < height; y++) img.data.set(px.subarray((height - 1 - y) * width * 4, (height - y) * width * 4), y * width * 4);
      canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      canvas.getContext("2d")!.putImageData(img, 0, 0);
    } catch (err) {
      console.warn("[substrate] preview failed", err);
    } finally {
      stack.dispose(gl);
      deleteTarget(gl, half);
      deleteTarget(gl, small);
    }
    return canvas;
  }

  setFit(fit: FitMode) {
    if (this.current) this.current.fit = fit;
    if (this.incoming) this.incoming.fit = fit;
    this.renderer.requestFrame();
  }

  setPaused(paused: boolean) {
    if (paused === this.paused) return;
    this.paused = paused;
    if (paused) this.pausedAt = performance.now();
    else {
      this.startedAt += performance.now() - this.pausedAt;
      this.lastFrame = 0;
    }
    this.current?.setPaused(paused);
    this.incoming?.setPaused(paused);
  }

  private finishTransition() {
    const gl = this.renderer.gl;
    this.current?.dispose(gl);
    this.current = this.incoming;
    this.incoming = null;
  }

  render(gl: WebGL2RenderingContext, fit: FitPass, copy: FullscreenPass, canvasHeight: number, now: number) {
    const f: FrameInfo = {
      time: (now - this.startedAt) / 1000,
      dt: this.lastFrame ? (now - this.lastFrame) / 1000 : 0,
      frame: this.frameCount++,
      width: Math.max(1, Math.round(this.rect.width)),
      height: Math.max(1, Math.round(this.rect.height)),
      mouseX: this.mouse.x,
      mouseY: this.mouse.y,
    };
    this.lastFrame = now;

    const from = this.current?.render(gl, fit, f) ?? null;
    const to = this.incoming?.render(gl, fit, f) ?? null;

    // Present into the viewport rect (GL's origin is bottom-left).
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    const y = canvasHeight - (this.rect.y + this.rect.height);
    gl.viewport(this.rect.x, y, f.width, f.height);

    if (this.incoming && this.transition && this.transitionDef) {
      const progress = this.transitionDef.duration > 0
        ? Math.min(1, (now - this.transitionStart) / this.transitionDef.duration)
        : 1;
      if (to) this.transition.render(gl, { from, to, progress, output: null, frame: f });
      else if (from) copy.draw(gl, { u_input: from }, {}, null);
      if (progress >= 1 && to) {
        this.finishTransition();
        this.renderer.requestFrame(); // one more frame to settle
      }
    } else if (from) {
      copy.draw(gl, { u_input: from }, {}, null);
    }
  }

  dispose() {
    const gl = this.renderer.gl;
    this.current?.dispose(gl);
    this.incoming?.dispose(gl);
    this.transition?.dispose(gl);
  }
}

/** Owns the canvas, the GL context and the on-demand frame loop for a window. */
export class Renderer {
  readonly gl: WebGL2RenderingContext;
  readonly viewports: Viewport[] = [];
  private fit: FitPass;
  private copy: FullscreenPass;
  private rafId = 0;
  private paused = false;
  private dpr = window.devicePixelRatio || 1;

  constructor(readonly canvas: HTMLCanvasElement, gl: WebGL2RenderingContext) {
    this.gl = gl;
    this.fit = new FitPass(gl);
    this.copy = new FullscreenPass(gl, COPY);
    // GPU reset (driver update, sleep): simplest robust recovery is a reload.
    canvas.addEventListener("webglcontextlost", (e) => e.preventDefault());
    canvas.addEventListener("webglcontextrestored", () => location.reload());
    new ResizeObserver(() => this.requestFrame()).observe(canvas);
  }

  /** Plain copy of a texture into a target (linear filtering). */
  copyInto(gl: WebGL2RenderingContext, tex: WebGLTexture, out: RenderTarget) {
    this.copy.draw(gl, { u_input: tex }, {}, out);
  }

  addViewport() {
    const v = new Viewport(this);
    this.viewports.push(v);
    return v;
  }

  setPaused(paused: boolean) {
    if (paused === this.paused) return;
    this.paused = paused;
    for (const v of this.viewports) v.setPaused(paused);
    if (paused) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    } else this.requestFrame();
  }

  requestFrame() {
    if (this.paused || this.rafId) return;
    this.rafId = requestAnimationFrame((now) => this.frame(now));
  }

  private frame(now: number) {
    this.rafId = 0;
    if (this.paused) return;
    const gl = this.gl;
    const w = Math.round(this.canvas.clientWidth * this.dpr);
    const h = Math.round(this.canvas.clientHeight * this.dpr);
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    // Frame areas outside viewports stay black.
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, w, h);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    for (const v of this.viewports) v.render(gl, this.fit, this.copy, h, now);
    if (this.viewports.some((v) => v.busy)) this.requestFrame();
  }
}
