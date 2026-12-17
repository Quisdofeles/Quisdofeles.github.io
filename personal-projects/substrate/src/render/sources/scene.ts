
import { uploadTexture } from "../gl";
import type { FrameInfo, Source } from "../types";

/** What a scene module's default export returns. */
export interface SceneInstance {
  render(time: number, dt: number): void;
  resize?(width: number, height: number): void;
  dispose?(): void;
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
 *     camera.position.z = 3;
 *     const cube = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshNormalMaterial());
 *     scene.add(cube);
 *     return {
 *       render(time) { cube.rotation.set(time * 0.4, time * 0.6, 0); renderer.render(scene, camera); },
 *       resize(w, h) { renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix(); },
 *       dispose() { renderer.dispose(); },
 *     };
 *   }
 */
export class SceneSource implements Source {
  readonly kind = "scene" as const;
  readonly animated = true;
  width = 0;
  height = 0;
  mipmaps = false;
  private canvas = document.createElement("canvas");
  private scene: SceneInstance | null = null;
  private tex: WebGLTexture | null = null;

  constructor(private url: string) {}

  async init(gl: WebGL2RenderingContext) {
    // Three.js loads only when a scene is actually used (keeps other wallpapers light).
    const [THREE, mod] = await Promise.all([import("three"), import(/* @vite-ignore */ this.url)]);
    this.canvas.width = 1280;
    this.canvas.height = 720;
    this.scene = mod.default({ canvas: this.canvas, THREE, width: 1280, height: 720 });
    this.tex = gl.createTexture()!;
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
    this.scene.render(f.time, f.dt);
    uploadTexture(gl, this.tex, this.canvas, this.mipmaps);
    return this.tex;
  }

  setPaused() {}

  dispose(gl: WebGL2RenderingContext) {
    this.scene?.dispose?.();
    gl.deleteTexture(this.tex);
  }
}
