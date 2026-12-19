import { uploadTexture } from "../gl";
import type { Source } from "../types";

/**
 * A looping, always-silent video. Uploads to the GPU only when a new video frame exists.
 * `onEnd` hears every time it reaches its end and starts over (presentations: videoToEnd).
 */
export class VideoSource implements Source {
  readonly kind = "video" as const;
  readonly animated = false; // event-driven: new video frame → requestFrame()
  width = 0;
  height = 0;
  mipmaps = false;
  private video = document.createElement("video");
  private tex: WebGLTexture | null = null;
  private dirty = false;
  private paused = false;
  private requestFrame: () => void = () => {};

  private lastTime = 0;

  constructor(private url: string, private onEnd?: () => void) {}

  async init(gl: WebGL2RenderingContext, requestFrame: () => void) {
    this.requestFrame = requestFrame;
    const v = this.video;
    v.muted = true; // never any sound
    v.volume = 0;
    v.loop = true;
    v.playsInline = true;
    v.preload = "auto";
    v.crossOrigin = "anonymous";
    v.src = this.url;
    await new Promise<void>((resolve, reject) => {
      v.addEventListener("loadeddata", () => resolve(), { once: true });
      v.addEventListener("error", () => reject(new Error(`Can't play ${this.url} (format not supported?)`)), {
        once: true,
      });
    });
    this.width = v.videoWidth;
    this.height = v.videoHeight;
    this.tex = gl.createTexture()!;
    this.dirty = true;
    this.watchFrames();
    if (!this.paused) await v.play().catch(() => {});
  }

  private watchFrames() {
    const onFrame = (_: number, meta: VideoFrameCallbackMetadata) => {
      // Back near the start after being further on: it looped (it reached its end).
      if (meta.mediaTime + 0.5 < this.lastTime) this.onEnd?.();
      this.lastTime = meta.mediaTime;
      this.dirty = true;
      this.requestFrame();
      this.video.requestVideoFrameCallback(onFrame);
    };
    this.video.requestVideoFrameCallback(onFrame);
  }

  texture(gl: WebGL2RenderingContext) {
    if (this.tex && this.dirty && this.video.readyState >= 2) {
      uploadTexture(gl, this.tex, this.video, this.mipmaps);
      this.dirty = false;
    }
    return this.tex;
  }

  setPaused(paused: boolean) {
    this.paused = paused;
    if (paused) this.video.pause(); // stops decoding: no GPU/CPU while paused
    else void this.video.play().catch(() => {});
  }

  dispose(gl: WebGL2RenderingContext) {
    this.video.pause();
    this.video.removeAttribute("src");
    this.video.load();
    gl.deleteTexture(this.tex);
  }
}
