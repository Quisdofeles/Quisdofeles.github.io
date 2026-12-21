// Built-in scenes (v0.13): wallpapers that come with the app, shown in the carousel next to the
// user's own media without any file. Ids start "builtin:" (a colon can't be in a Windows file
// name, so they never clash with a real file). They can't be deleted or put in a presentation.
//
// A built-in scene has settings (numbers, so motion [~] can move them, like effect settings),
// a few presets, and the interactive camera (orbit.ts).
import type { MediaItem } from "../../bridge";
import { motionOn, moveValue, type Motion } from "../effects/motion";
import type { FrameInfo, RenderTarget, Source } from "../types";
import { ensureTarget, deleteTarget } from "../gl";
import { Orbit, viewSettings, type ViewSettings } from "./orbit";
import { PlanetRenderer, type PlanetParams } from "./planet";

/** A scene's saved settings (`ui.wallpapers[id].scene`), from ./settings. */
export interface SceneSettings {
  /** Camera: auto-rotate, glide, zoom limits (every interactive scene). */
  view?: Partial<ViewSettings>;
  /** Built-in scenes: their own settings by key, and motion on any of them. */
  params?: Record<string, number>;
  motion?: Record<string, Motion>;
  /** Built-in scenes: their choices and switches (not animatable), by key. */
  options?: Record<string, string | boolean>;
}

/** A choice (chips) or a switch ([x]) of a built-in scene. */
export interface SceneOption {
  key: string;
  label: string;
  /** Chips to pick from; none = an on/off switch. */
  choices?: string[];
  default: string | boolean;
}

export interface SceneParam {
  key: string;
  /** Shown in ./settings. */
  label: string;
  min: number;
  max: number;
  step: number;
  unit: string;
  default: number;
}

export interface ScenePreset {
  id: string;
  values: Record<string, number>;
  /** Motion the preset turns on (every other setting's motion goes off). */
  motion?: Record<string, Motion>;
}

export interface BuiltinScene {
  id: string;
  name: string;
  params: SceneParam[];
  presets: ScenePreset[];
  options?: SceneOption[];
  /** Commands in ./settings (e.g. ./scramble): run on the scene on screen. */
  commands?: string[];
  /** Its own camera defaults ([view] tab). */
  view?: Partial<ViewSettings>;
  /** [view] zoom-in limit as named steps (the Earth: city .. continent), % of the scene's framing. */
  zoomStops?: { name: string; value: number }[];
  /** Turns by its own `spin` setting: no auto_rotate in [view]. */
  ownSpin?: boolean;
}

export const PLANET_ID = "builtin:planet";

const drift = (speed: number, amount: number, offset = 0): Motion => ({ on: true, shape: "drift", speed, amount, offset });

export const PLANET: BuiltinScene = {
  id: PLANET_ID,
  name: "ringed_planet",
  params: [
    { key: "tilt", label: "tilt", min: 0, max: 90, step: 1, unit: "°", default: 16 },
    { key: "angle", label: "angle", min: -90, max: 90, step: 1, unit: "°", default: -28 },
    { key: "size", label: "size", min: 0.4, max: 2, step: 0.05, unit: "x", default: 1 },
    { key: "flow", label: "flow", min: 0, max: 4, step: 0.05, unit: "x", default: 1 },
    { key: "glow", label: "glow", min: 0, max: 2, step: 0.05, unit: "x", default: 1 },
    { key: "stars", label: "stars", min: 0, max: 2, step: 0.05, unit: "x", default: 1 },
  ],
  presets: [
    { id: "eclipse", values: { tilt: 16, angle: -28, size: 1, flow: 1, glow: 1 } },
    { id: "edge_on", values: { tilt: 3, angle: -40, size: 1.15, flow: 0.8, glow: 1.2 } },
    { id: "open", values: { tilt: 40, angle: -22, size: 1.2, flow: 1, glow: 1 } },
    { id: "wide", values: { tilt: 24, angle: -48, size: 1.85, flow: 1.2, glow: 0.9 } },
    { id: "slow_burn", values: { tilt: 18, angle: 14, size: 1, flow: 0.3, glow: 1.5 } },
    {
      id: "wander",
      values: { tilt: 18, angle: -28, size: 1.1, flow: 1, glow: 1.1 },
      motion: { tilt: drift(30, 14), angle: drift(45, 25, 0.3), size: drift(60, 0.2, 0.6) },
    },
  ],
};

export const CUBE_ID = "builtin:cube";

/** A puzzle cube that scrambles when shaken and solves itself (v0.14). */
export const CUBE: BuiltinScene = {
  id: CUBE_ID,
  name: "puzzle_cube",
  params: [
    { key: "speed", label: "speed", min: 0.25, max: 4, step: 0.05, unit: "/s", default: 0.8 },
    { key: "spin", label: "spin", min: 0, max: 40, step: 1, unit: "°/s", default: 10 },
    { key: "glow", label: "glow", min: 0, max: 2, step: 0.05, unit: "", default: 1 },
  ],
  presets: [],
  options: [
    { key: "method", label: "solve", choices: ["human", "fast"], default: "human" },
    { key: "style", label: "stickers", choices: ["classic", "grayscale", "neon"], default: "classic" },
  ],
  commands: ["scramble"],
};

export const EARTH_ID = "builtin:earth";

/** The Earth (v0.16): NASA night lights, EOX Sentinel-2 day imagery, live day/night line. */
export const EARTH: BuiltinScene = {
  id: EARTH_ID,
  name: "earth",
  params: [
    { key: "spin", label: "spin", min: 0, max: 10, step: 0.1, unit: "°/s", default: 1.5 },
    { key: "tour_speed", label: "tour_speed", min: 0.25, max: 3, step: 0.05, unit: "x", default: 1 },
    { key: "atmosphere", label: "atmosphere", min: 0, max: 2, step: 0.05, unit: "x", default: 1 },
    { key: "lights", label: "city_lights", min: 0, max: 3, step: 0.05, unit: "x", default: 1 },
  ],
  presets: [],
  options: [
    { key: "mode", label: "mode", choices: ["day", "night", "live"], default: "live" },
    { key: "cache", label: "tile_cache", choices: ["256mb", "512mb", "1gb", "2gb", "4gb"], default: "1gb" },
    { key: "tour", label: "tour", default: true },
    { key: "clouds", label: "clouds", default: true },
  ],
  view: { zoomMin: 0.1, zoomMax: 150, autoRotate: false },
  zoomStops: [
    { name: "city", value: 0.1 },
    { name: "region", value: 1 },
    { name: "country", value: 5 },
    { name: "continent", value: 20 },
  ],
  ownSpin: true,
};

export const BUILTIN_SCENES: BuiltinScene[] = [PLANET, CUBE, EARTH];

/** A built-in scene's choices and switches, defaults filled in. */
export function sceneOptions(scene: BuiltinScene, s: SceneSettings | undefined): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  for (const o of scene.options ?? []) {
    const v = s?.options?.[o.key];
    out[o.key] = o.choices ? (typeof v === "string" && o.choices.includes(v) ? v : o.default) : typeof v === "boolean" ? v : o.default;
  }
  return out;
}

export const isBuiltin = (id: string | null | undefined) => !!id && id.startsWith("builtin:");
export const builtinScene = (id: string | null | undefined) => BUILTIN_SCENES.find((s) => s.id === id) ?? null;

/** The carousel cards for the built-in scenes (thumbnails are drawn in the page, once). */
export function builtinMedia(): MediaItem[] {
  return BUILTIN_SCENES.map((s) => ({
    id: s.id,
    name: s.name,
    kind: "scene",
    path: "",
    size: 0,
    stamp: "builtin-1",
    thumb: thumbs.get(s.id) ?? null,
    meta: null,
    folder: null,
    builtin: true,
  }));
}

/** A scene's settings with every missing value filled in from its defaults. */
export function sceneValues(scene: BuiltinScene, s: SceneSettings | undefined): Record<string, number> {
  const out: Record<string, number> = {};
  for (const p of scene.params) {
    const v = s?.params?.[p.key];
    out[p.key] = typeof v === "number" && Number.isFinite(v) ? Math.max(p.min, Math.min(p.max, v)) : p.default;
  }
  return out;
}

/** The preset these settings match (values and motion), or null (changed by hand). */
export function matchingPreset(scene: BuiltinScene, s: SceneSettings | undefined): string | null {
  const v = sceneValues(scene, s);
  for (const pr of scene.presets) {
    const same = scene.params.every((p) => Math.abs((pr.values[p.key] ?? p.default) - v[p.key]) < p.step / 2);
    const moving = scene.params.filter((p) => motionOn(s?.motion?.[p.key])).map((p) => p.key);
    const wants = Object.keys(pr.motion ?? {});
    if (same && moving.length === wants.length && wants.every((k) => moving.includes(k))) return pr.id;
  }
  return null;
}

// ---------- The planet as a wallpaper source ----------

/** Anything showing an interactive scene: main.ts drives its camera and settings. */
export interface InteractiveSource extends Source {
  orbit: Orbit | null;
  configure(s: SceneSettings | undefined): void;
  /** A setting's value right now (moved by motion), or null when it isn't moving. */
  live(key: string): number | null;
  /** A left-drag moved this much (CSS px), while dragging. */
  drag?(dx: number, dy: number): void;
  /** True while the scene took over the drag (the cube being shaken): no camera glide after it. */
  readonly shaking?: boolean;
  /** A ./command from ./settings. */
  command?(id: string): void;
  /** Messages between the monitors' copies of this scene (main.ts passes them on). */
  send?: ((msg: unknown) => void) | null;
  receive?(msg: unknown): void;
}

export function isInteractive(src: Source | null | undefined): src is InteractiveSource {
  return !!src && "orbit" in src && !!(src as InteractiveSource).orbit;
}

export class PlanetSource implements InteractiveSource {
  readonly kind = "scene" as const;
  readonly animated = true;
  width = 0;
  height = 0;
  orbit: Orbit | null = null;
  private renderer: PlanetRenderer | null = null;
  private target: RenderTarget | null = null;
  private values: Record<string, number>;
  private motion: Record<string, Motion> = {};
  private moved: Record<string, number> = {};
  private flowTime = 0;
  private time = 0;

  constructor(private settings: SceneSettings | undefined) {
    this.values = sceneValues(PLANET, settings);
    this.motion = { ...(settings?.motion ?? {}) };
  }

  async init(gl: WebGL2RenderingContext, requestFrame: () => void) {
    this.renderer = new PlanetRenderer(gl);
    this.orbit = new Orbit(viewSettings(this.settings?.view), { yaw: 0, pitch: 0 }, requestFrame);
  }

  configure(s: SceneSettings | undefined) {
    this.settings = s;
    this.values = sceneValues(PLANET, s);
    this.motion = { ...(s?.motion ?? {}) };
    this.orbit?.configure(viewSettings(s?.view));
  }

  live(key: string) {
    return motionOn(this.motion[key]) ? (this.moved[key] ?? null) : null;
  }

  private params(time: number): PlanetParams {
    const out: Record<string, number> = {};
    for (const p of PLANET.params) {
      const m = this.motion[p.key];
      out[p.key] = motionOn(m) ? moveValue(m, this.values[p.key], p.min, p.max, time, `${PLANET_ID}:${p.key}`) : this.values[p.key];
    }
    this.moved = out;
    return out as unknown as PlanetParams;
  }

  texture(gl: WebGL2RenderingContext, f: FrameInfo) {
    if (!this.renderer || !this.orbit) return null;
    this.width = f.width;
    this.height = f.height;
    const dt = Math.min(0.1, Math.max(0, f.time - this.time));
    this.time = f.time;
    const p = this.params(f.time);
    this.flowTime += dt * p.flow;
    const cam = this.orbit.step(dt);
    this.target = ensureTarget(gl, this.target, f.width, f.height);
    this.renderer.draw(gl, f.width, f.height, p, cam, this.flowTime, this.target);
    return this.target.texture;
  }

  setPaused() {}

  dispose(gl: WebGL2RenderingContext) {
    this.orbit?.dispose();
    this.renderer?.dispose(gl);
    deleteTarget(gl, this.target);
  }
}

// ---------- Thumbnails ----------

const thumbs = new Map<string, string>();

/** Draw a built-in scene's card picture (once per page). */
export async function builtinThumb(id: string): Promise<string | null> {
  const have = thumbs.get(id);
  if (have) return have;
  if (id === EARTH_ID) {
    const { earthThumb } = await import("./earth/source");
    const url = await earthThumb();
    if (url) thumbs.set(id, url);
    return url;
  }
  if (id === CUBE_ID) {
    const { cubeThumb } = await import("./cube/view");
    const url = await cubeThumb();
    if (url) thumbs.set(id, url);
    return url;
  }
  if (id !== PLANET_ID) return null;
  const canvas = document.createElement("canvas");
  canvas.width = 1280;
  canvas.height = 720;
  const gl = canvas.getContext("webgl2", { preserveDrawingBuffer: true, antialias: false });
  if (!gl) return null;
  const r = new PlanetRenderer(gl);
  try {
    const p = sceneValues(PLANET, undefined) as unknown as PlanetParams;
    r.draw(gl, canvas.width, canvas.height, p, { yaw: 0, pitch: 0, zoom: 1, at: 0 }, 40, null);
    const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, "image/jpeg", 0.88));
    if (!blob) return null;
    const url = URL.createObjectURL(blob);
    thumbs.set(id, url);
    return url;
  } finally {
    r.dispose(gl);
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
}
