// The Substrate render pipeline: Layers → scene target → Effects (ping-pong) → screen.
//
// Low-power rules:
// - Frames are drawn only on demand. With nothing animated, a frame is drawn once
//   (on start/resize) and the GPU then sits idle.
// - While paused, no frames are scheduled at all.
// - `maxFps` caps animated content (0 = display refresh rate).
// - `renderScale` < 1 renders at lower resolution (handy for ASCII-style effects).
import { bindTarget, createContext, createTarget, deleteTarget } from "./gl";
import type { Effect, FrameInfo, Layer, RenderTarget } from "./types";

export interface PipelineOptions {
  maxFps: number;
  renderScale: number;
}

export class Pipeline {
  private gl: WebGL2RenderingContext;
  private scene: RenderTarget | null = null;
  private ping: RenderTarget | null = null;
  private pong: RenderTarget | null = null;
  private rafId = 0;
  private paused = false;
  private contextLost = false;
  private startedAt = performance.now();
  private pausedAt = 0;
  private lastFrameAt = 0;
  private frameCount = 0;

  constructor(
    private canvas: HTMLCanvasElement,
    private layers: Layer[],
    private effects: Effect[],
    private options: PipelineOptions = { maxFps: 0, renderScale: 1 },
  ) {
    this.gl = createContext(canvas);

    canvas.addEventListener("webglcontextlost", (e) => {
      e.preventDefault(); // allows the browser to restore it (after sleep/driver reset)
      this.contextLost = true;
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    });
    canvas.addEventListener("webglcontextrestored", () => {
      this.contextLost = false;
      this.scene = this.ping = this.pong = null;
      void this.initStages().then(() => this.requestFrame());
    });

    new ResizeObserver(() => this.requestFrame()).observe(canvas);
    document.addEventListener("visibilitychange", () => this.requestFrame());
  }

  async start() {
    await this.initStages();
    this.requestFrame();
  }

  setPaused(paused: boolean) {
    if (paused === this.paused) return;
    this.paused = paused;
    if (paused) {
      this.pausedAt = performance.now();
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    } else {
      // Don't count paused time in `time`.
      this.startedAt += performance.now() - this.pausedAt;
      this.lastFrameAt = 0;
      this.requestFrame();
    }
  }

  /** Ask for one frame (coalesced). Does nothing while paused. */
  requestFrame() {
    if (this.paused || this.contextLost || this.rafId) return;
    this.rafId = requestAnimationFrame((now) => this.frame(now));
  }

  private get animated() {
    return (
      this.layers.some((l) => l.animated) || this.effects.some((e) => e.enabled && e.animated)
    );
  }

  private async initStages() {
    for (const stage of [...this.layers, ...this.effects]) await stage.init(this.gl);
  }

  private resizeIfNeeded(): boolean {
    const scale = (window.devicePixelRatio || 1) * this.options.renderScale;
    const w = Math.max(1, Math.round(this.canvas.clientWidth * scale));
    const h = Math.max(1, Math.round(this.canvas.clientHeight * scale));
    if (this.canvas.width === w && this.canvas.height === h && this.scene) return false;
    this.canvas.width = w;
    this.canvas.height = h;
    const gl = this.gl;
    for (const t of [this.scene, this.ping, this.pong]) deleteTarget(gl, t);
    // Offscreen targets exist only when effects need them.
    const needTargets = this.effects.some((e) => e.enabled);
    this.scene = needTargets ? createTarget(gl, w, h) : null;
    this.ping = needTargets ? createTarget(gl, w, h) : null;
    this.pong = needTargets ? createTarget(gl, w, h) : null;
    for (const stage of [...this.layers, ...this.effects]) stage.resize?.(w, h);
    return true;
  }

  private frame(now: number) {
    this.rafId = 0;
    if (this.paused || this.contextLost) return;

    // Frame cap for animated content.
    const minInterval = this.options.maxFps > 0 ? 1000 / this.options.maxFps : 0;
    if (this.lastFrameAt && now - this.lastFrameAt < minInterval - 1) {
      this.requestFrame();
      return;
    }
    const dt = this.lastFrameAt ? (now - this.lastFrameAt) / 1000 : 0;
    this.lastFrameAt = now;

    this.resizeIfNeeded();
    const gl = this.gl;
    const info: FrameInfo = {
      time: (now - this.startedAt) / 1000,
      dt,
      frame: this.frameCount++,
      width: gl.drawingBufferWidth,
      height: gl.drawingBufferHeight,
    };

    const active = this.effects.filter((e) => e.enabled);
    const sceneTarget = active.length ? this.scene : null;

    // 1. Layers → scene (or straight to the screen when there are no effects).
    bindTarget(gl, sceneTarget);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    for (const layer of this.layers) layer.render(gl, sceneTarget, info);

    // 2. Effects, ping-ponging between two targets; the last one draws to the screen.
    let input = this.scene?.texture ?? null;
    active.forEach((effect, i) => {
      const last = i === active.length - 1;
      const output = last ? null : i % 2 === 0 ? this.ping : this.pong;
      effect.apply(gl, input!, output, info);
      input = output?.texture ?? null;
    });

    if (this.animated) this.requestFrame();
  }
}
