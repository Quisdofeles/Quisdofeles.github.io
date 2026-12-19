import { FullscreenPass, deleteTarget, ensureTarget, uploadTexture } from "../gl";
import type { RenderTarget, Source } from "../types";

/** Loop blend (per wallpaper): the last `length` seconds crossfade into the first. */
export interface LoopBlend {
  on: boolean;
  /** Seconds. */
  length: number;
}

const MIX = /* glsl */ `#version 300 es
precision highp float; in vec2 v_uv; out vec4 o;
uniform sampler2D u_a; uniform sampler2D u_b; uniform float u_k;
void main() { o = vec4(mix(texture(u_a, v_uv).rgb, texture(u_b, v_uv).rgb, u_k), 1.0); }`;

interface Player {
  el: HTMLVideoElement;
  tex: WebGLTexture | null;
  dirty: boolean;
  /** mediaTime of its last presented frame. */
  time: number;
}

/**
 * A looping, always-silent video (v0.11: loop blend).
 *
 * Without loop blend the browser's own loop runs (measured in WebView2: the loop costs about
 * one extra frame, ~48ms at 30fps; a second player started at the last frame was worse,
 * ~250ms, since a paused video takes that long to start).
 *
 * Loop blend: a second player of the same file waits on frame 0. `length` seconds before
 * the end it starts (early enough to hide its start-up), and the two are crossfaded over that
 * stretch, the end into the start, so loops that don't quite match still look smooth. Then
 * it is the one showing and the old one waits on frame 0. The loop is `length` shorter
 * (the start plays under the fade).
 *
 * Uploads to the GPU only when a player has a new frame. `onEnd` hears every loop
 * (presentations: videoToEnd).
 */
export class VideoSource implements Source {
  readonly kind = "video" as const;
  readonly animated = false; // event-driven: new video frame → requestFrame()
  width = 0;
  height = 0;
  mipmaps = false;
  private front!: Player;
  private spare!: Player;
  /** The spare has been started: switching (no blend) or crossfading (blend). */
  private handing = false;
  private blendFrom = 0;
  private paused = false;
  private disposed = false;
  private requestFrame: () => void = () => {};
  private mix: FullscreenPass | null = null;
  private out: RenderTarget | null = null;

  constructor(private url: string, private onEnd?: () => void, private blend: LoopBlend = { on: false, length: 1 }) {}

  private player(): Player {
    const el = document.createElement("video");
    el.muted = true; // never any sound
    el.volume = 0;
    el.loop = false; // looping is ours (see above)
    el.playsInline = true;
    el.preload = "auto";
    el.crossOrigin = "anonymous";
    el.src = this.url;
    return { el, tex: null, dirty: false, time: 0 };
  }

  private loaded(p: Player) {
    return new Promise<void>((resolve, reject) => {
      if (p.el.readyState >= 2) return resolve();
      p.el.addEventListener("loadeddata", () => resolve(), { once: true });
      p.el.addEventListener("error", () => reject(new Error(`Can't play ${this.url} (format not supported?)`)), { once: true });
    });
  }

  async init(gl: WebGL2RenderingContext, requestFrame: () => void) {
    this.requestFrame = requestFrame;
    this.front = this.player();
    this.spare = this.player();
    await Promise.all([this.loaded(this.front), this.loaded(this.spare)]);
    this.width = this.front.el.videoWidth;
    this.height = this.front.el.videoHeight;
    for (const p of [this.front, this.spare]) {
      p.tex = gl.createTexture()!;
      p.dirty = true;
      this.watch(p);
      p.el.addEventListener("ended", () => this.onEnded(p));
    }
    this.front.el.loop = !this.blend.on;
    if (!this.paused) await this.front.el.play().catch(() => {});
  }

  /** Loop blend changed in ./settings: takes effect from the next loop. */
  setLoopBlend(blend: LoopBlend) {
    this.blend = blend;
    if (this.front && !this.handing) this.front.el.loop = !blend.on;
  }

  private blendLength() {
    const d = this.front.el.duration;
    if (!this.blend.on || !Number.isFinite(d)) return 0;
    return Math.max(0, Math.min(this.blend.length, d / 3));
  }

  private watch(p: Player) {
    const onFrame = (_: number, meta: VideoFrameCallbackMetadata) => {
      if (this.disposed) return;
      // The browser's own loop (no blend): back near the start after being further on.
      if (p === this.front && p.el.loop && meta.mediaTime + 0.5 < p.time) this.onEnd?.();
      p.time = meta.mediaTime;
      p.dirty = true;
      if (p === this.front) this.frontFrame();
      this.requestFrame();
      p.el.requestVideoFrameCallback(onFrame);
    };
    p.el.requestVideoFrameCallback(onFrame);
  }

  /** The showing player presented a frame: time to start the spare? */
  private frontFrame() {
    const blend = this.blendLength();
    if (this.handing || !blend || this.front.el.loop) return;
    const startAt = this.front.el.duration - blend;
    if (this.front.time >= startAt) {
      this.handing = true;
      this.blendFrom = startAt;
      if (!this.paused) void this.spare.el.play().catch(() => {});
    }
  }

  private onEnded(p: Player) {
    if (p !== this.front) return;
    // The crossfade is done (or it never started: a dropped frame): the spare shows now.
    if (!this.handing && !this.paused) void this.spare.el.play().catch(() => {});
    this.swap();
  }

  /** The spare is showing now; the old one parks on frame 0 for the next loop. */
  private swap() {
    const old = this.front;
    this.front = this.spare;
    this.spare = old;
    this.handing = false;
    old.el.pause();
    old.el.currentTime = 0;
    this.front.el.loop = !this.blend.on; // blend turned off meanwhile: the browser loops again
    this.onEnd?.();
    this.requestFrame();
  }

  texture(gl: WebGL2RenderingContext) {
    for (const p of [this.front, this.spare]) {
      if (p.tex && p.dirty && p.el.readyState >= 2) {
        uploadTexture(gl, p.tex, p.el, this.mipmaps);
        p.dirty = false;
      }
    }
    const blend = this.blendLength();
    if (!this.handing || !blend) return this.front.tex;
    // Crossfading: the end of the showing player into the start of the spare.
    const k = Math.max(0, Math.min(1, (this.front.time - this.blendFrom) / blend));
    this.mix ??= new FullscreenPass(gl, MIX);
    this.out = ensureTarget(gl, this.out, this.width || 1, this.height || 1);
    const s = k * k * (3 - 2 * k);
    this.mix.draw(gl, { u_a: this.front.tex!, u_b: this.spare.tex! }, { u_k: s }, this.out);
    return this.out.texture;
  }

  setPaused(paused: boolean) {
    this.paused = paused;
    if (!this.front) return;
    // Paused: no decoding at all. Resumed: whatever was playing plays on.
    const playing = this.handing ? [this.front, this.spare] : [this.front];
    for (const p of playing) {
      if (paused) p.el.pause();
      else void p.el.play().catch(() => {});
    }
  }

  dispose(gl: WebGL2RenderingContext) {
    this.disposed = true;
    for (const p of [this.front, this.spare]) {
      if (!p) continue;
      p.el.pause();
      p.el.removeAttribute("src");
      p.el.load();
      gl.deleteTexture(p.tex);
    }
    this.mix?.dispose(gl);
    deleteTarget(gl, this.out);
  }
}
