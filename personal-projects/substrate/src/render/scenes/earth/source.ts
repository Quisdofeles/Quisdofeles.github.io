// The Earth as a wallpaper (v0.16, user asked). Drag spins it (the land follows the pointer at
// any height), the wheel zooms from the whole planet down to city level, it glides after you
// let go. Tour mode flies it round the world by itself while nobody touches it. Both monitors
// show the same view: touches are shared like the other 3D scenes, and the tour, the spin and
// the sun all come from the wall clock.
//
// Imagery (free, no account or key; credit shown on screen while it's drawn):
//   day   — EOxCloudless 2024 by EOX IT Services GmbH (contains modified Copernicus Sentinel
//           data 2024), CC BY-NC-SA 4.0: https://cloudless.eox.at
//   night — NASA GIBS, VIIRS Black Marble 2016 (city lights).
//   built in (offline) — NASA GIBS Blue Marble + Black Marble, whole planet.
import { api } from "../../../bridge";
import { motionOn, moveValue, type Motion } from "../../effects/motion";
import type { FrameInfo } from "../../types";
import { EARTH, EARTH_ID, sceneOptions, sceneValues, type InteractiveSource, type SceneSettings } from "../builtin";
import { Orbit, viewSettings } from "../orbit";
import { angleDiff, dir, norm, subsolar, type Vec3 } from "./geo";
import { GlobeRenderer, type EarthCamera, type EarthLook, type EarthMode } from "./globe";
import { tourAt } from "./tour";
import dayUrl from "../../../assets/earth/earth_day.jpg";
import nightUrl from "../../../assets/earth/earth_night.jpg";

/** Height above the ground at zoom 1 (Earth radii): the whole planet fills the screen height. */
export const ALT1 = 3;
/** Near the ground the camera tips up towards the horizon, up to this. */
const TILT_MAX = (40 * Math.PI) / 180;
/** Seconds without a touch before the tour takes over again. */
const TOUR_IDLE_MS = 8000;
/** One tour stop at tour_speed 1. */
const TOUR_PERIOD = 60;
const CACHE_MB: Record<string, number> = { "256mb": 256, "512mb": 512, "1gb": 1024, "2gb": 2048, "4gb": 4096 };

const tiltFor = (alt: number) => {
  const t = (Math.log(0.3) - Math.log(alt)) / (Math.log(0.3) - Math.log(0.006));
  const x = Math.max(0, Math.min(1, t));
  return TILT_MAX * x * x * (3 - 2 * x);
};

/** Cloud cover fades out on the way down (it would only blur the ground). */
const cloudsFor = (alt: number) => {
  const t = (Math.log(alt) - Math.log(0.03)) / (Math.log(0.3) - Math.log(0.03));
  return Math.max(0, Math.min(1, t));
};

export class EarthSource implements InteractiveSource {
  readonly kind = "scene" as const;
  width = 0;
  height = 0;
  orbit: Orbit | null = null;
  send: ((msg: unknown) => void) | null = null;
  private globe: GlobeRenderer | null = null;
  private values: Record<string, number>;
  private motion: Record<string, Motion> = {};
  private options: Record<string, string | boolean>;
  private moved: Record<string, number> = {};
  private time = 0;
  private requestFrame: () => void = () => {};
  private liveTimer = 0;
  private credit: HTMLElement | null = null;
  private touring = false;
  /** Where the tour camera is (eased towards the tour's path). */
  private tourCam: { lat: number; lon: number; alt: number } | null = null;

  constructor(private settings: SceneSettings | undefined) {
    this.values = sceneValues(EARTH, settings);
    this.motion = { ...(settings?.motion ?? {}) };
    this.options = sceneOptions(EARTH, settings);
  }

  async init(gl: WebGL2RenderingContext, requestFrame: () => void) {
    this.requestFrame = requestFrame;
    this.globe = new GlobeRenderer(gl, requestFrame);
    const start = tourAt(Date.now(), this.period());
    this.orbit = new Orbit(this.viewFor(this.settings), { yaw: start.lon, pitch: start.lat }, requestFrame);
    this.orbit.zoomStep = 1.3;
    this.orbit.place({ yaw: start.lon, pitch: start.lat, zoom: this.options.tour ? start.alt / ALT1 : 1 });
    this.orbit.cam.at = 0; // nobody touched it yet: the tour may start at once
    await this.globe.loadBase(dayUrl, nightUrl);
    void api.setTileCap(CACHE_MB[String(this.options.cache)] ?? 1024);
    // Live mode: the day/night line creeps along even when nothing else moves.
    this.liveTimer = window.setInterval(() => {
      if (this.options.mode === "live") this.requestFrame();
    }, 20000);
    this.credit = document.createElement("div");
    this.credit.className = "earth-credit t";
    (document.querySelector(".area") ?? document.body).append(this.credit);
    requestFrame();
  }

  private viewFor(s: SceneSettings | undefined) {
    const v = viewSettings(s?.view, EARTH.view);
    return { ...v, autoRotate: false };
  }

  configure(s: SceneSettings | undefined) {
    this.settings = s;
    this.values = sceneValues(EARTH, s);
    this.motion = { ...(s?.motion ?? {}) };
    const cache = this.options.cache;
    this.options = sceneOptions(EARTH, s);
    if (this.options.cache !== cache) void api.setTileCap(CACHE_MB[String(this.options.cache)] ?? 1024);
    this.orbit?.configure(this.viewFor(s));
    this.requestFrame();
  }

  live(key: string) {
    return motionOn(this.motion[key]) ? (this.moved[key] ?? null) : null;
  }

  private value(key: string) {
    const p = EARTH.params.find((x) => x.key === key)!;
    const m = this.motion[key];
    const v = motionOn(m) ? moveValue(m, this.values[key], p.min, p.max, this.time, `${EARTH_ID}:${key}`) : this.values[key];
    this.moved[key] = v;
    return v;
  }

  private period() {
    return TOUR_PERIOD / Math.max(0.25, this.values?.tour_speed ?? 1);
  }

  get animated() {
    if (!this.globe || !this.orbit) return false;
    const anyMotion = EARTH.params.some((p) => motionOn(this.motion[p.key]));
    const clouds = !!this.options.clouds && cloudsFor(this.orbit.cam.zoom * ALT1) > 0;
    return this.orbit.busy || this.touring || !!this.options.tour || this.values.spin > 0 || clouds || this.globe.fading || anyMotion;
  }

  /** Tour and idle spin steer the camera while nobody touches it. */
  private steer(dt: number) {
    const o = this.orbit!;
    const now = Date.now();
    const idle = now - o.cam.at;
    this.touring = !!this.options.tour && !o.handled && idle > TOUR_IDLE_MS;
    if (this.touring) {
      const target = tourAt(now, this.period());
      const cur = this.tourCam ?? { lat: o.cam.pitch, lon: o.cam.yaw, alt: o.cam.zoom * ALT1 };
      // Ease towards the tour's path (so taking over from where the user left it glides).
      const k = 1 - Math.exp(-dt * 1.1);
      cur.lat += (target.lat - cur.lat) * k;
      cur.lon += angleDiff(target.lon, cur.lon) * k;
      cur.alt = Math.exp(Math.log(cur.alt) + (Math.log(target.alt) - Math.log(cur.alt)) * k);
      this.tourCam = cur;
      o.place({ yaw: cur.lon, pitch: cur.lat, zoom: cur.alt / ALT1 });
      return;
    }
    this.tourCam = null;
    // Idle spin: eastward, like the real thing seen from space; slower near the ground.
    const spin = this.options.tour ? 0 : this.value("spin");
    if (spin > 0 && !o.handled && idle > 3000) {
      const rate = (spin * Math.PI) / 180 / Math.max(0.6, Math.cos(o.cam.pitch));
      o.place({ yaw: o.cam.yaw - rate * dt * Math.min(1, o.cam.zoom), pitch: o.cam.pitch, zoom: o.cam.zoom });
    }
  }

  texture(_gl: WebGL2RenderingContext, f: FrameInfo) {
    const globe = this.globe;
    const o = this.orbit;
    if (!globe || !o) return null;
    this.width = f.width;
    this.height = f.height;
    const dt = Math.min(0.1, Math.max(0, f.time - this.time));
    this.time = f.time;
    this.steer(dt);
    const view = o.step(dt);
    const alt = Math.max(1e-5, view.zoom * ALT1);
    // The land follows the pointer at any height.
    o.dragScale = alt * 0.103;
    o.yawScale = 1 / Math.max(0.15, Math.cos(view.pitch));
    const cam: EarthCamera = { lat: view.pitch, lon: view.yaw, alt, tilt: tiltFor(alt) };
    const mode = String(this.options.mode) as EarthMode;
    const look: EarthLook = {
      mode,
      sun: mode === "day" ? this.dayLight(cam) : sunDir(),
      atmosphere: this.value("atmosphere"),
      lights: this.value("lights"),
      clouds: this.options.clouds ? cloudsFor(alt) : 0,
      cloudTime: (Date.now() / 1000) % 20000,
    };
    this.value("spin");
    this.value("tour_speed");
    const out = globe.draw(f.width, f.height, cam, look);
    this.showCredit(mode);
    return out.texture;
  }

  /** Day mode: a soft light from the upper left of the view, so the globe still looks round. */
  private dayLight(cam: EarthCamera): Vec3 {
    const { F, R, U } = GlobeRenderer.frame(cam);
    return norm([-F[0] * 0.8 + U[0] * 0.45 - R[0] * 0.35, -F[1] * 0.8 + U[1] * 0.45 - R[1] * 0.35, -F[2] * 0.8 + U[2] * 0.45 - R[2] * 0.35]);
  }

  /** The credits the imagery needs, shown while it's drawn (EOX: required by its licence). */
  private showCredit(mode: EarthMode) {
    if (!this.credit) return;
    const parts: string[] = [];
    // Night up close shapes the lights with the day picture, so EOX is on screen then too.
    if (this.globe?.usedDayTiles) parts.push("EOxCloudless https://cloudless.eox.at by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2024)");
    parts.push(mode === "day" ? "NASA GIBS (Blue Marble)" : "NASA GIBS (Blue Marble, VIIRS Black Marble)");
    const text = `// imagery: ${parts.join(" | ")}`;
    if (this.credit.textContent !== text) this.credit.textContent = text;
  }

  /** Renderer numbers, for measuring. */
  get stats() {
    return this.globe?.stats ?? null;
  }

  setPaused() {}

  dispose() {
    clearInterval(this.liveTimer);
    this.credit?.remove();
    this.orbit?.dispose();
    this.globe?.dispose();
    this.globe = null;
  }
}

function sunDir(): Vec3 {
  const s = subsolar(Date.now());
  return dir(s.lat, s.lon);
}

// ---------- Thumbnail ----------

/** The carousel card: the whole-planet maps, half lit (no downloads). */
export async function earthThumb(): Promise<string | null> {
  const canvas = document.createElement("canvas");
  canvas.width = 1280;
  canvas.height = 720;
  const gl = canvas.getContext("webgl2", { preserveDrawingBuffer: true, antialias: false });
  if (!gl) return null;
  const g = new GlobeRenderer(gl, () => {});
  g.store.online = false;
  try {
    await g.loadBase(dayUrl, nightUrl);
    const cam: EarthCamera = { lat: 0.42, lon: -0.35, alt: ALT1 * 0.85, tilt: 0 };
    const { F, R, U } = GlobeRenderer.frame(cam);
    // Sun off to the upper right: the sunset line runs across the planet.
    const sun = norm([R[0] * 0.9 - F[0] * 0.3 + U[0] * 0.2, R[1] * 0.9 - F[1] * 0.3 + U[1] * 0.2, R[2] * 0.9 - F[2] * 0.3 + U[2] * 0.2]);
    const out = g.draw(canvas.width, canvas.height, cam, { mode: "live", sun, atmosphere: 1, lights: 1.2, clouds: 0.8, cloudTime: 400 });
    // Copy the target to the canvas.
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, out.framebuffer);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
    gl.blitFramebuffer(0, 0, canvas.width, canvas.height, 0, 0, canvas.width, canvas.height, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, "image/jpeg", 0.88));
    return blob ? URL.createObjectURL(blob) : null;
  } catch {
    return null;
  } finally {
    g.dispose();
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
}
