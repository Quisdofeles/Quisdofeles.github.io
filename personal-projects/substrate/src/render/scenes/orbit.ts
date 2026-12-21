// The camera of an interactive 3D scene (v0.13): left-drag on bare desktop turns it, the
// wheel zooms between limits, it glides after letting go, and (if set) it starts turning
// slowly by itself a few seconds after the last touch. Every monitor shows the same view:
// the one being touched sends its camera, the others follow (main.ts → scene_camera).
//
// Auto-rotate is worked out from the shared wall clock (Date.now), not frame by frame, so two
// monitors that stopped at the same view keep turning in step.

/** Where the camera is: turned round the scene (yaw), above or below it (pitch), how far. */
export interface CameraState {
  yaw: number;
  pitch: number;
  /** 1 = the scene's own framing; smaller = closer. */
  zoom: number;
  /** Wall-clock ms of the last touch (auto-rotate counts from here). */
  at: number;
}

/** A scene's view settings (`ui.wallpapers[id].scene.view`), in ./settings → [view]. */
export interface ViewSettings {
  autoRotate: boolean;
  /** Degrees per second. */
  speed: number;
  /** Keep turning for a moment after letting go. */
  glide: boolean;
  /** Zoom limits, % of the scene's own framing (smaller = closer). */
  zoomMin: number;
  zoomMax: number;
}

export const DEFAULT_VIEW: ViewSettings = { autoRotate: false, speed: 4, glide: true, zoomMin: 40, zoomMax: 250 };

/** A scene may have its own defaults (the Earth zooms much closer). */
export const viewSettings = (s: Partial<ViewSettings> | undefined, base: Partial<ViewSettings> = {}): ViewSettings => ({ ...DEFAULT_VIEW, ...base, ...(s ?? {}) });

/** Seconds after the last touch before auto-rotate starts. */
const IDLE_S = 3;
/** Auto-rotate eases in over about a second (1/s). */
const SPIN_EASE = 1.2;
/** Radians per CSS px of drag. */
const DRAG_RATE = 0.0045;
/** Glide: speed halves about every 0.2s. */
const GLIDE_DECAY = 3.5;
const PITCH_LIMIT = (85 * Math.PI) / 180;
const clampPitch = (p: number) => Math.max(-PITCH_LIMIT, Math.min(PITCH_LIMIT, p));

export class Orbit {
  /** Where it was left (auto-rotate adds to the yaw from `cam.at`). */
  cam: CameraState;
  private zoomTo: number;
  private dragging = false;
  private following = false;
  private followTimer = 0;
  private vel = { yaw: 0, pitch: 0 };
  private trail: { t: number; dx: number; dy: number }[] = [];
  private moved = false;
  /** The camera to draw with this frame (auto-rotate included). */
  view: CameraState;
  /** Called with the camera each frame the user moved it here (drag, glide, zoom). */
  onUserCamera: ((s: CameraState) => void) | null = null;
  /** Drag speed (the Earth slows it near the ground so the land follows the pointer). */
  dragScale = 1;
  /** Extra on the yaw (the Earth: degrees of longitude get shorter towards the poles). */
  yawScale = 1;
  /** Zoom per wheel notch. */
  zoomStep = 1.12;

  constructor(
    public settings: ViewSettings,
    start: { yaw: number; pitch: number } = { yaw: 0, pitch: 0 },
    private requestFrame: () => void = () => {},
  ) {
    this.cam = { ...start, zoom: 1, at: Date.now() };
    this.zoomTo = 1;
    this.view = { ...this.cam };
  }

  private touch() {
    this.cam.at = Date.now();
    this.requestFrame();
  }

  dragStart() {
    this.bake();
    this.dragging = true;
    this.following = false;
    this.vel = { yaw: 0, pitch: 0 };
    this.trail = [];
    this.touch();
  }

  /** CSS px moved since the last call. */
  dragBy(dx: number, dy: number) {
    if (!this.dragging) return;
    const rate = DRAG_RATE * this.dragScale;
    this.cam.yaw -= dx * rate * this.yawScale;
    this.cam.pitch = clampPitch(this.cam.pitch + dy * rate);
    const t = performance.now();
    this.trail.push({ t, dx, dy });
    while (this.trail.length && t - this.trail[0].t > 80) this.trail.shift();
    this.moved = true;
    this.touch();
  }

  /** Let go. Returns the release speed in CSS px per second (0 if the pointer had stopped). */
  dragEnd(): number {
    if (!this.dragging) return 0;
    this.dragging = false;
    // Release speed from the last ~80ms of moves (none if the pointer had stopped).
    const t = performance.now();
    const recent = this.trail.filter((p) => t - p.t <= 80);
    let speed = 0;
    if (recent.length >= 2) {
      const span = Math.max(16, t - recent[0].t) / 1000;
      const dx = recent.reduce((a, p) => a + p.dx, 0);
      const dy = recent.reduce((a, p) => a + p.dy, 0);
      speed = Math.hypot(dx, dy) / span;
      const rate = DRAG_RATE * this.dragScale;
      if (this.settings.glide) this.vel = { yaw: (-dx * rate * this.yawScale) / span, pitch: (dy * rate) / span };
    }
    this.trail = [];
    this.moved = true;
    this.touch();
    return speed;
  }

  /** No glide after this release (the scene used the drag for something else, e.g. the cube was shaken). */
  stopGlide() {
    this.vel = { yaw: 0, pitch: 0 };
  }

  /** Wheel notches (+ = zoom in). */
  zoomBy(notches: number) {
    this.bake();
    const lo = this.settings.zoomMin / 100;
    const hi = this.settings.zoomMax / 100;
    this.zoomTo = Math.max(lo, Math.min(hi, this.zoomTo * Math.pow(this.zoomStep, -notches)));
    this.moved = true;
    this.touch();
  }

  /** Steer the camera from the scene itself (the Earth's tour): not a touch, not sent to the others. */
  place(s: { yaw: number; pitch: number; zoom: number }) {
    if (this.dragging) return;
    this.cam.yaw = s.yaw;
    this.cam.pitch = clampPitch(s.pitch);
    this.cam.zoom = this.zoomTo = s.zoom;
    this.vel = { yaw: 0, pitch: 0 };
  }

  /** True while the user is turning it or it glides. */
  get handled() {
    return this.dragging || Math.abs(this.vel.yaw) + Math.abs(this.vel.pitch) > 1e-3;
  }

  /** Another monitor's camera (sent every frame it moves there). */
  follow(s: CameraState) {
    this.cam = { ...s };
    this.zoomTo = s.zoom;
    this.vel = { yaw: 0, pitch: 0 };
    this.dragging = false;
    this.following = true;
    clearTimeout(this.followTimer);
    this.followTimer = window.setTimeout(() => {
      this.following = false;
      this.requestFrame();
    }, 150);
    this.requestFrame();
  }

  configure(s: ViewSettings) {
    this.bake();
    this.settings = s;
    this.zoomTo = Math.max(s.zoomMin / 100, Math.min(s.zoomMax / 100, this.zoomTo));
    this.moved = true;
    this.touch();
  }

  /** Fold the auto-rotation so far into the camera (before the user takes over). */
  private bake() {
    this.cam.yaw = this.view.yaw;
  }

  private spinAngle(now: number) {
    if (!this.settings.autoRotate || this.dragging || this.following) return 0;
    const s = (now - this.cam.at) / 1000 - IDLE_S;
    if (s <= 0) return 0;
    // Integral of speed × (1 - e^(-k s)): eases in, then turns at full speed.
    const rate = (this.settings.speed * Math.PI) / 180;
    return rate * (s - (1 - Math.exp(-SPIN_EASE * s)) / SPIN_EASE);
  }

  /** Is the camera moving (needs frames)? */
  get busy() {
    return (
      this.dragging ||
      Math.abs(this.vel.yaw) + Math.abs(this.vel.pitch) > 1e-3 ||
      Math.abs(this.zoomTo - this.cam.zoom) > 1e-4 ||
      this.settings.autoRotate
    );
  }

  /** Advance glide and zoom easing by dt seconds; returns the camera to draw with. */
  step(dt: number): CameraState {
    dt = Math.min(0.1, Math.max(0, dt));
    const c = this.cam;
    if (!this.dragging && !this.following && Math.abs(this.vel.yaw) + Math.abs(this.vel.pitch) > 1e-3) {
      c.yaw += this.vel.yaw * dt;
      const p = c.pitch + this.vel.pitch * dt;
      c.pitch = clampPitch(p);
      if (c.pitch !== p) this.vel.pitch = 0; // hit the limit
      const k = Math.exp(-GLIDE_DECAY * dt);
      this.vel.yaw *= k;
      this.vel.pitch *= k;
      if (Math.abs(this.vel.yaw) + Math.abs(this.vel.pitch) <= 1e-3) this.vel = { yaw: 0, pitch: 0 };
      c.at = Date.now(); // the idle wait starts when it settles
      this.moved = true;
    }
    if (Math.abs(this.zoomTo - c.zoom) > 1e-4) {
      c.zoom += (this.zoomTo - c.zoom) * (1 - Math.exp(-12 * dt));
      if (Math.abs(this.zoomTo - c.zoom) <= 1e-4) c.zoom = this.zoomTo;
      if (!this.following) this.moved = true;
    }
    if (this.moved && !this.following) {
      this.moved = false;
      this.onUserCamera?.({ ...c });
    }
    this.moved = false;
    this.view = { ...c, yaw: c.yaw + this.spinAngle(Date.now()) };
    return this.view;
  }

  dispose() {
    clearTimeout(this.followTimer);
  }
}
