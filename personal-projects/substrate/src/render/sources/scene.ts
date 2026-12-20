import { uploadTexture } from "../gl";
import type { FrameInfo, Source } from "../types";
import { Orbit, viewSettings } from "../scenes/orbit";
import type { InteractiveSource, SceneSettings } from "../scenes/builtin";

/** The camera Substrate hands an interactive scene each frame (v0.13). */
export interface SceneView {
  /** Radians round the scene (left-drag sideways), 0 = the scene's own front. */
  yaw: number;
  /** Radians above (+) or below (-), at most ±85°. */
  pitch: number;
  /** 1 = the scene's own framing; smaller = closer (the wheel), within the ./settings limits. */
  zoom: number;
}

/** What a scene module's default export returns. */
export interface SceneInstance {
  render(time: number, dt: number, view: SceneView): void;
  resize?(width: number, height: number): void;
  dispose?(): void;
  /** true: left-drag on bare desktop turns `view`, the wheel zooms it (and Explorer's
   *  selection box and right-click menu are off over bare desktop while it shows). */
  interactive?: boolean;
}

/**
 * A JS scene file (e.g. Three.js). The module draws into its own canvas; each frame that
 * canvas is copied into the pipeline so effects and transitions apply to it too.
 *
 * Example scene file (spinning-cube.js):
 *   export default function ({ canvas, THREE, width, height }) {
 *     const renderer = new THREE.WebGLRenderer({ canvas });
 *     renderer.setSize(width, height, false);
 *     const scene = new THREE.Scene();
 *     const camera = new THREE.PerspectiveCamera(50, width / height, 0.1, 100);
 *     const cube = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshNormalMaterial());
 *     scene.add(cube);
 *     return {
 *       interactive: true,
 *       render(time, dt, view) {
 *         const d = 3 * view.zoom;
 *         camera.position.set(d * Math.cos(view.pitch) * Math.sin(view.yaw), d * Math.sin(view.pitch),
 *                             d * Math.cos(view.pitch) * Math.cos(view.yaw));
 *         camera.lookAt(0, 0, 0);
 *         cube.rotation.y = time * 0.4;
 *         renderer.render(scene, camera);
 *       },
 *       resize(w, h) { renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix(); },
 *       dispose() { renderer.dispose(); },
 *     };
 *   }
 */
export class SceneSource implements Source, InteractiveSource {
  readonly kind = "scene" as const;
  readonly animated = true;
  width = 0;
  height = 0;
  mipmaps = false;
  orbit: Orbit | null = null;
  private canvas = document.createElement("canvas");
  private scene: SceneInstance | null = null;
  private tex: WebGLTexture | null = null;
  private still = new Orbit(viewSettings(undefined));

  constructor(
    private url: string,
    private settings?: SceneSettings,
  ) {}

  async init(gl: WebGL2RenderingContext, requestFrame: () => void) {
    // Three.js loads only when a scene is actually used (keeps other wallpapers light).
    const [THREE, mod] = await Promise.all([import("three"), import(/* @vite-ignore */ this.url)]);
    this.canvas.width = 1280;
    this.canvas.height = 720;
    this.scene = mod.default({ canvas: this.canvas, THREE, width: 1280, height: 720 });
    if (this.scene?.interactive) this.orbit = new Orbit(viewSettings(this.settings?.view), { yaw: 0, pitch: 0 }, requestFrame);
    this.tex = gl.createTexture()!;
  }

  configure(s: SceneSettings | undefined) {
    this.settings = s;
    this.orbit?.configure(viewSettings(s?.view));
  }

  live() {
    return null;
  }

  texture(gl: WebGL2RenderingContext, f: FrameInfo) {
    if (!this.scene || !this.tex) return null;
    if (this.canvas.width !== f.width || this.canvas.height !== f.height) {
      this.canvas.width = f.width;
      this.canvas.height = f.height;
      this.scene.resize?.(f.width, f.height);
    }
    this.width = f.width;
    this.height = f.height;
    const v = (this.orbit ?? this.still).step(f.dt);
    this.scene.render(f.time, f.dt, { yaw: v.yaw, pitch: v.pitch, zoom: v.zoom });
    uploadTexture(gl, this.tex, this.canvas, this.mipmaps);
    return this.tex;
  }

  setPaused() {}

  dispose(gl: WebGL2RenderingContext) {
    this.orbit?.dispose();
    this.scene?.dispose?.();
    gl.deleteTexture(this.tex);
  }
}
