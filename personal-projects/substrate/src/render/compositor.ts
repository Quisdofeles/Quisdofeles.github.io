// The compositor: one GL canvas per window, one viewport per wallpaper area.
//
// Low-power rules (unchanged from v0.1):
// - Frames are drawn only on demand. A still image with a still effect is drawn once.
// - Videos request a frame only when they have a new frame (not every display refresh).
// - While paused, nothing is scheduled and videos stop decoding.
// - Never more than MAX_FPS frames a second, whatever moves (motion, transitions, videos):
//   always under the display's refresh, always light on the GPU (user's rule, v0.11).
import type { FitMode } from "../bridge";
import { FitPass } from "./fit";
import { ensureTarget, deleteTarget, FullscreenPass } from "./gl";
import { EffectStack } from "./effects/stack";
import type { Layer } from "./effects/types";
import { movedLayers } from "./effects/motion";
import { findEffect, withDefaults } from "./effects/registry";
import type { FrameInfo, RenderTarget, Source } from "./types";
import { PresetPlayer } from "./transitions/player";
import { QUICK_FADE } from "./transitions/registry";
import type { TransitionPreset } from "./transitions/types";

/** The frame-rate ceiling for everything the wallpaper draws. */
export const MAX_FPS = 60;

const COPY = /* glsl */ `#version 300 es
precision highp float; in vec2 v_uv; out vec4 o; uniform sampler2D u_input;
void main() { o = texture(u_input, v_uv); }`;

/** The outgoing wallpaper over the incoming one over black (both premultiplied). */
const OVER = /* glsl */ `#version 300 es
precision highp float; in vec2 v_uv; out vec4 o;
uniform sampler2D u_a; uniform sampler2D u_b; uniform bool u_hasA; uniform bool u_hasB;
void main() {
  vec4 a = u_hasA ? texture(u_a, v_uv) : vec4(0.0);
  vec4 b = u_hasB ? texture(u_b, v_uv) : vec4(0.0);
  o = vec4(a.rgb + (1.0 - a.a) * b.rgb, 1.0);
}`;

/**
 * How one wallpaper hands over to the next.
 *   exit      the outgoing wallpaper's exit (null: none set)
 *   entrance  the incoming wallpaper's entrance (null: none set)
 *   connect   sequence: the entrance starts when the exit ends (black in between);
 *             overlap: it starts `overlap` (0..1) of the way before the exit ends
 * Neither set: a quick crossfade, straight from one to the other.
 */
export interface TransitionPlan {
  exit: TransitionPreset | null;
  entrance: TransitionPreset | null;
  connect: "sequence" | "overlap";
  overlap: number;
}

export const NO_PLAN: TransitionPlan = { exit: null, entrance: null, connect: "sequence", overlap: 0.5 };

/** A switch in progress. Times in ms from `start`. */
interface Run {
  from: Composition | null;
  to: Composition;
  exit: PresetPlayer | null;
  entrance: PresetPlayer | null;
  exitLen: number;
  entStart: number;
  entLen: number;
  start: number;
  /** A preview (same wallpaper out and back in): nothing is disposed at the end. */
  preview: boolean;
}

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

  /** Its effect layers (transitions read them to animate their settings). */
  get layers(): Layer[] {
    return this.stack.layers;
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
  private run: Run | null = null;
  private startedAt = performance.now();
  private frameCount = 0;
  private lastFrame = 0;
  private pausedAt = 0;
  private paused = false;
  private generation = 0;
  mouse = { x: -1, y: -1 };

  constructor(private renderer: Renderer) {}

  /** Seconds on this viewport's clock (stops while paused): the time motion runs on. */
  time(now = performance.now()) {
    return ((this.paused ? this.pausedAt : now) - this.startedAt) / 1000;
  }

  get busy() {
    return this.run !== null || (this.current?.animated ?? false);
  }

  /** Swap in new media, handing over as `plan` says. */
  async show(source: Source, layers: Layer[], fit: FitMode, plan: TransitionPlan = NO_PLAN) {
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
    // A switch already running? Finish it instantly, then start the new one.
    if (this.run) this.finish();
    const from = this.current;
    let exit: PresetPlayer | null = null;
    let entrance: PresetPlayer | null = null;
    let entStart = 0;
    if (!plan.exit && !plan.entrance) {
      // Nothing set: a quick crossfade, the old one fading out over the new one.
      if (from) exit = new PresetPlayer(gl, QUICK_FADE);
      else entrance = new PresetPlayer(gl, QUICK_FADE);
    } else {
      // A side that isn't set gets the quick fade, so it still goes through black cleanly.
      if (from) exit = new PresetPlayer(gl, plan.exit ?? QUICK_FADE);
      entrance = new PresetPlayer(gl, plan.entrance ?? QUICK_FADE);
      const len = exit?.total ?? 0;
      entStart = plan.connect === "overlap" ? len * (1 - Math.max(0, Math.min(1, plan.overlap))) : len;
    }
    this.run = { from, to: comp, exit, entrance, exitLen: exit?.total ?? 0, entStart, entLen: entrance?.total ?? 0, start: performance.now(), preview: false };
    this.current = comp;
    this.renderer.requestFrame();
    return true;
  }

  /** Play a transition preset on what's showing (exit, then entrance), without switching. */
  preview(preset: TransitionPreset) {
    const cur = this.current;
    if (!cur) return;
    if (this.run) this.finish();
    const gl = this.renderer.gl;
    const exit = new PresetPlayer(gl, preset);
    const entrance = new PresetPlayer(gl, preset);
    // A short beat of black between, so you can see where one ends and the other begins.
    const gap = 250;
    this.run = { from: cur, to: cur, exit, entrance, exitLen: exit.total, entStart: exit.total + gap, entLen: entrance.total, start: performance.now(), preview: true };
    this.renderer.requestFrame();
  }

  /** New effect layers, live (the mixer calls this on every change; no reload, no transition). */
  setLayers(layers: Layer[]) {
    this.layers = layers;
    this.current?.stack.setLayers(layers);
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
    if (this.run?.from && this.run.from !== this.current) this.run.from.setPaused(paused);
  }

  /** End the switch: the outgoing wallpaper and the players go. */
  private finish() {
    const run = this.run;
    if (!run) return;
    const gl = this.renderer.gl;
    this.run = null;
    if (run.from && run.from !== run.to) run.from.dispose(gl);
    run.to.stack.overrides = null;
    run.exit?.dispose(gl);
    run.entrance?.dispose(gl);
  }

  render(gl: WebGL2RenderingContext, fit: FitPass, copy: FullscreenPass, over: FullscreenPass, canvasHeight: number, now: number) {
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
    const dpr = window.devicePixelRatio || 1;
    const present = () => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(this.rect.x, canvasHeight - (this.rect.y + this.rect.height), f.width, f.height);
    };

    const run = this.run;
    if (!run) {
      const tex = this.current?.render(gl, fit, f) ?? null;
      present();
      if (tex) copy.draw(gl, { u_input: tex }, {}, null);
      return;
    }

    const t = now - run.start;
    const showA = !!run.from && !!run.exit && t < run.exitLen;
    const showB = t >= run.entStart;
    // In a preview the same wallpaper is both: only one side runs at a time.
    let a: WebGLTexture | null = null;
    let b: WebGLTexture | null = null;
    if (showA && run.from && run.exit) {
      run.from.stack.overrides = run.exit.overrides(movedLayers(run.from.layers, f.time, findEffect, withDefaults), t, true);
      const tex = run.from.render(gl, fit, f);
      if (tex) a = run.exit.apply(gl, tex, t, f, dpr, true);
    }
    if (showB && !(run.preview && showA)) {
      const tb = t - run.entStart;
      run.to.stack.overrides = run.entrance ? run.entrance.overrides(movedLayers(run.to.layers, f.time, findEffect, withDefaults), tb) : null;
      const tex = run.to.render(gl, fit, f);
      if (tex) b = run.entrance ? run.entrance.apply(gl, tex, tb, f, dpr) : tex;
    }
    present();
    over.draw(gl, { u_a: a, u_b: b }, { u_hasA: a !== null, u_hasB: b !== null }, null);

    // Done once both sides are through (and the new one has drawn at least once).
    const end = Math.max(run.exitLen, run.entStart + run.entLen);
    if (t >= end && (b !== null || !run.to.ready)) {
      this.finish();
      this.renderer.requestFrame(); // one more frame, settled
    }
  }

  dispose() {
    const gl = this.renderer.gl;
    this.finish();
    this.current?.dispose(gl);
  }
}

/** Owns the canvas, the GL context and the on-demand frame loop for a window. */
export class Renderer {
  readonly gl: WebGL2RenderingContext;
  readonly viewports: Viewport[] = [];
  private fit: FitPass;
  private copy: FullscreenPass;
  private over: FullscreenPass;
  private rafId = 0;
  private paused = false;
  private dpr = window.devicePixelRatio || 1;
  /** Frames drawn and time spent on them (CPU side), for the app_usage module. */
  private counted = { frames: 0, ms: 0, since: performance.now(), lastTick: 0, gap: Infinity };
  /** When the next frame is due (the MAX_FPS cap). */
  private due = 0;

  constructor(readonly canvas: HTMLCanvasElement, gl: WebGL2RenderingContext) {
    this.gl = gl;
    this.fit = new FitPass(gl);
    this.copy = new FullscreenPass(gl, COPY);
    this.over = new FullscreenPass(gl, OVER);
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

  /** Frames per second and ms per frame since the last call, and the refresh rate seen. */
  stats() {
    const c = this.counted;
    const now = performance.now();
    const secs = Math.max(0.001, (now - c.since) / 1000);
    const out = {
      fps: c.frames / secs,
      frameMs: c.frames ? c.ms / c.frames : 0,
      // The shortest gap between back-to-back frames is one refresh.
      refresh: Number.isFinite(c.gap) ? Math.round(1000 / c.gap) : 60,
    };
    Object.assign(c, { frames: 0, ms: 0, since: now });
    return out;
  }

  private frame(now: number) {
    this.rafId = 0;
    if (this.paused) return;
    const c = this.counted;
    // Every display refresh counts for the refresh rate, drawn or skipped.
    if (c.lastTick && now - c.lastTick > 2) c.gap = Math.min(c.gap, now - c.lastTick);
    c.lastTick = now;
    // The cap: skip display refreshes until the next frame is due. Due times advance by a
    // fixed step (not from "now"), so a 165Hz display alternates 2- and 3-refresh gaps and
    // averages exactly MAX_FPS; half a refresh of slack keeps 60Hz displays at every frame.
    const step = 1000 / MAX_FPS;
    const slack = Math.min(step / 2, (Number.isFinite(c.gap) ? c.gap : 1000 / 60) / 2);
    if (this.due && now < this.due - slack) {
      this.rafId = requestAnimationFrame((n) => this.frame(n));
      return;
    }
    this.due = this.due && now - this.due < step ? this.due + step : now + step;
    const t0 = performance.now();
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
    for (const v of this.viewports) v.render(gl, this.fit, this.copy, this.over, h, now);
    c.frames++;
    c.ms += performance.now() - t0;
    if (this.viewports.some((v) => v.busy)) this.requestFrame();
    else {
      c.lastTick = 0; // idle: the next frame's gap says nothing about the refresh rate
      this.due = 0; // the next frame after idle draws at once
    }
  }
}
