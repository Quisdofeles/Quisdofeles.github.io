import { uploadTexture } from "../gl";
import type { FrameInfo, Source } from "../types";
import type { CameraState, ModelViewer } from "../model/viewer";

/** A model wallpaper's own settings (`ui.wallpapers[id].model`). */
export interface ModelSettings {
  lighting: "studio" | "showroom" | "night" | "flat";
  background: "black" | "charcoal" | "gray" | "gradient";
  /** Spin slowly a few seconds after the last touch, from wherever it was left. */
  autoRotate: boolean;
  /** Auto-rotate speed, degrees per second. */
  speed: number;
  /** Play the file's own animations (if it has any). */
  animation: boolean;
  /** Zoom limits, % of the auto-framed distance (smaller = closer). */
  zoomMin: number;
  zoomMax: number;
  /** Render scale, % of the screen's pixels (the pipeline scales it up). */
  scale: number;
  aa: boolean;
}

export const DEFAULT_MODEL: ModelSettings = {
  lighting: "studio",
  background: "gradient",
  autoRotate: true,
  speed: 6,
  animation: true,
  zoomMin: 40,
  zoomMax: 250,
  scale: 100,
  aa: true,
};

export function modelSettings(s: Partial<ModelSettings> | undefined): ModelSettings {
  return { ...DEFAULT_MODEL, ...(s ?? {}) };
}

/** Seconds after the last touch before auto-rotate starts. */
const IDLE_S = 3;
/** Radians per CSS px of drag. */
const DRAG_RATE = 0.0045;
/** Momentum: velocity halves about every 0.2s. */
const GLIDE_DECAY = 3.5;
/** Auto-rotate eases in over about a second. */
const SPIN_EASE = 2.5;

/**
 * A .glb/.gltf in the built-in viewer. Three.js draws into its own canvas, copied into the
 * pipeline each frame it changes, so effects and transitions apply to it like any media.
 * It only draws when something moves (a drag, the glide after it, the zoom easing, the
 * auto-rotate, the file's animation); a still model costs nothing.
 */
export class ModelSource implements Source {
  readonly kind = "model" as const;
  width = 0;
  height = 0;
  mipmaps = false;
  viewer: ModelViewer | null = null;
  private canvas = document.createElement("canvas");
  private tex: WebGLTexture | null = null;
  private requestFrame: () => void = () => {};
  private dirty = true;
  private dragging = false;
  /** Momentum, radians per second. */
  private vel = { yaw: 0, pitch: 0 };
  /** Recent drag moves, for the release velocity. */
  private trail: { t: number; dx: number; dy: number }[] = [];
  private lastTouch = performance.now();
  private spin = 0;
  private idleTimer = 0;
  /** Called with the camera each frame the user moved it (drag, glide, zoom): other monitors follow. */
  onUserCamera: ((s: CameraState) => void) | null = null;
  private userMoved = false;
  /** Following another monitor's drag: no local momentum until it lets go. */
  private following = false;
  /** Dev measurement: skip the per-frame copy into the pipeline. */
  static skipUpload = false;

  constructor(
    private url: string,
    public settings: ModelSettings,
  ) {}

  async init(gl: WebGL2RenderingContext, requestFrame: () => void) {
    this.requestFrame = requestFrame;
    const { ModelViewer } = await import("../model/viewer");
    this.canvas.width = 1280;
    this.canvas.height = 720;
    this.viewer = new ModelViewer(this.canvas, this.settings);
    await this.viewer.load(this.url);
    this.tex = gl.createTexture()!;
    this.touched();
  }

  get animated() {
    const v = this.viewer;
    if (!v) return false;
    return (
      this.dragging ||
      Math.abs(this.vel.yaw) + Math.abs(this.vel.pitch) > 1e-3 ||
      Math.abs(v.zoomTo - v.cam.zoom) > 1e-4 ||
      this.spinning ||
      v.animating
    );
  }

  private get spinning() {
    return this.settings.autoRotate && !this.dragging && !this.following && performance.now() - this.lastTouch >= IDLE_S * 1000;
  }

  /** Something touched the camera: auto-rotate waits IDLE_S from now. */
  private touched() {
    this.lastTouch = performance.now();
    this.spin = 0;
    clearTimeout(this.idleTimer);
    if (this.settings.autoRotate) this.idleTimer = window.setTimeout(() => this.wake(), IDLE_S * 1000 + 20);
    this.wake();
  }

  private wake() {
    this.dirty = true;
    this.requestFrame();
  }

  // ---------- Input (CSS px) ----------

  dragStart() {
    this.dragging = true;
    this.following = false;
    this.vel = { yaw: 0, pitch: 0 };
    this.trail = [];
    this.touched();
  }

  dragBy(dx: number, dy: number) {
    const v = this.viewer;
    if (!v || !this.dragging) return;
    v.cam.yaw -= dx * DRAG_RATE;
    v.cam.pitch = clampPitch(v.cam.pitch + dy * DRAG_RATE);
    const t = performance.now();
    this.trail.push({ t, dx, dy });
    while (this.trail.length && t - this.trail[0].t > 80) this.trail.shift();
    this.userMoved = true;
    this.touched();
  }

  dragEnd() {
    if (!this.dragging) return;
    this.dragging = false;
    // Release velocity from the last ~80ms of moves (none if the pointer had stopped).
    const t = performance.now();
    const recent = this.trail.filter((p) => t - p.t <= 80);
    if (recent.length >= 2) {
      const span = Math.max(16, t - recent[0].t) / 1000;
      const dx = recent.reduce((a, p) => a + p.dx, 0);
      const dy = recent.reduce((a, p) => a + p.dy, 0);
      this.vel = { yaw: (-dx * DRAG_RATE) / span, pitch: (dy * DRAG_RATE) / span };
    }
    this.trail = [];
    this.touched();
  }

  /** Wheel notches (+ = towards the user's screen = zoom in). */
  zoomBy(notches: number) {
    const v = this.viewer;
    if (!v) return;
    const lo = this.settings.zoomMin / 100;
    const hi = this.settings.zoomMax / 100;
    v.zoomTo = Math.max(lo, Math.min(hi, v.zoomTo * Math.pow(1.12, -notches)));
    this.userMoved = true;
    this.touched();
  }

  /** Another monitor's camera (live while it's dragged). */
  follow(s: CameraState) {
    const v = this.viewer;
    if (!v) return;
    v.cam = { ...s };
    v.zoomTo = s.zoom;
    this.vel = { yaw: 0, pitch: 0 };
    this.following = true;
    clearTimeout(this.followTimer);
    // The other side sends every frame it moves; when it stops, so does following.
    this.followTimer = window.setTimeout(() => {
      this.following = false;
      this.touched();
    }, 150);
    this.touched();
  }
  private followTimer = 0;

  /** Settings changed (from ./settings): look and limits apply live. */
  configure(s: ModelSettings) {
    const aaChanged = s.aa !== this.settings.aa;
    this.settings = s;
    const v = this.viewer;
    if (!v) return;
    v.settings = s;
    if (aaChanged) {
      this.canvas = document.createElement("canvas");
      this.canvas.width = v.canvas.width;
      this.canvas.height = v.canvas.height;
      v.rebuild(this.canvas);
    } else v.applyLook();
    v.zoomTo = Math.max(s.zoomMin / 100, Math.min(s.zoomMax / 100, v.zoomTo));
    this.touched();
  }

  // ---------- Frames ----------

  texture(gl: WebGL2RenderingContext, f: FrameInfo) {
    const v = this.viewer;
    if (!v || !this.tex) return null;
    const scale = Math.max(0.25, Math.min(1, this.settings.scale / 100));
    const w = Math.max(1, Math.round(f.width * scale));
    const h = Math.max(1, Math.round(f.height * scale));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
      v.setSize(w, h);
      this.dirty = true;
    }
    this.width = w;
    this.height = h;
    const dt = Math.min(0.1, Math.max(0, f.dt));
    let moved = false;
    if (!this.dragging && !this.following) {
      // Momentum glide.
      if (Math.abs(this.vel.yaw) + Math.abs(this.vel.pitch) > 1e-3) {
        v.cam.yaw += this.vel.yaw * dt;
        const p = clampPitch(v.cam.pitch + this.vel.pitch * dt);
        if (p !== v.cam.pitch + this.vel.pitch * dt) this.vel.pitch = 0; // hit the limit
        v.cam.pitch = p;
        const k = Math.exp(-GLIDE_DECAY * dt);
        this.vel.yaw *= k;
        this.vel.pitch *= k;
        if (Math.abs(this.vel.yaw) + Math.abs(this.vel.pitch) <= 1e-3) this.vel = { yaw: 0, pitch: 0 };
        this.lastTouch = performance.now(); // the idle wait starts when it settles
        this.userMoved = true;
        moved = true;
      } else if (this.spinning) {
        // Auto-rotate from wherever it was left, easing in.
        this.spin += (1 - this.spin) * (1 - Math.exp(-SPIN_EASE * dt));
        v.cam.yaw += this.settings.speed * (Math.PI / 180) * this.spin * dt;
        moved = true;
      }
    }
    // Eased zoom.
    if (Math.abs(v.zoomTo - v.cam.zoom) > 1e-4) {
      v.cam.zoom += (v.zoomTo - v.cam.zoom) * (1 - Math.exp(-12 * dt));
      if (Math.abs(v.zoomTo - v.cam.zoom) <= 1e-4) v.cam.zoom = v.zoomTo;
      if (!this.following) this.userMoved = true;
      moved = true;
    }
    if (this.dragging) moved = true;
    if (moved || this.dirty || v.animating) {
      v.render(dt);
      if (!ModelSource.skipUpload || this.dirty) uploadTexture(gl, this.tex, this.canvas, this.mipmaps);
      this.dirty = false;
    }
    if (this.userMoved) {
      this.userMoved = false;
      this.onUserCamera?.({ ...v.cam });
    }
    return this.tex;
  }

  setPaused() {}

  dispose(gl: WebGL2RenderingContext) {
    clearTimeout(this.idleTimer);
    clearTimeout(this.followTimer);
    this.viewer?.dispose();
    this.viewer = null;
    gl.deleteTexture(this.tex);
  }
}

const PITCH_LIMIT = (85 * Math.PI) / 180;
function clampPitch(p: number) {
  return Math.max(-PITCH_LIMIT, Math.min(PITCH_LIMIT, p));
}
