// The 3D model viewer (v0.12): one .glb/.gltf drawn with Three.js into its own canvas.
//
// Loaded lazily (only when a model is shown or a thumbnail is made), so other wallpapers
// never load Three.js. Any glTF 2.0 file works: Draco, Meshopt and KTX2 compressed files are
// decoded (decoders in public/decoders/, needs 'wasm-unsafe-eval' in the CSP), glTF
// animations play, PBR materials and their extensions are Three's own.
//
// Camera: an orbit around the model's centre, written here (not OrbitControls): yaw, pitch
// (held inside ±85°, never flips), zoom as a factor of the auto-framed distance (eased),
// momentum after a drag. Every load starts at the same front three-quarter view (user's
// choice: nothing is remembered).
import * as THREE from "three";
import { GLTFLoader, type GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import { DRACOLoader } from "three/examples/jsm/loaders/DRACOLoader.js";
import { KTX2Loader } from "three/examples/jsm/loaders/KTX2Loader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import type { ModelSettings } from "../sources/model";

const DEG = Math.PI / 180;
/** The default view: front three-quarter, a little above. */
export const HOME = { yaw: 35 * DEG, pitch: 15 * DEG, zoom: 1 };
const PITCH_LIMIT = 85 * DEG;
const FOV = 35;

/** Camera state shared between monitors (zoom is a factor of the framed distance). */
export interface CameraState {
  yaw: number;
  pitch: number;
  zoom: number;
}

const BACKGROUNDS: Record<ModelSettings["background"], string | null> = {
  black: "#000000",
  charcoal: "#111111",
  gray: "#2a2a2a",
  gradient: null,
};

export class ModelViewer {
  renderer!: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(FOV, 16 / 9, 0.01, 1000);
  private model: THREE.Object3D | null = null;
  private mixer: THREE.AnimationMixer | null = null;
  private clips: THREE.AnimationClip[] = [];
  private env: THREE.Texture | null = null;
  private gradient: THREE.Texture | null = null;
  /** Directional lights ride with the camera (scaled to its distance); fills stay in the world. */
  private lights = new THREE.Group();
  private fills = new THREE.Group();
  /** Radius of the model's bounding sphere and the distance that frames it. */
  private radius = 1;
  private frameDist = 3;
  triangles = 0;
  /** The orbit. `zoomTo` is where the eased zoom is heading. */
  cam: CameraState = { ...HOME };
  zoomTo = 1;

  constructor(
    public canvas: HTMLCanvasElement,
    public settings: ModelSettings,
  ) {
    this.makeRenderer();
    this.scene.add(this.camera);
    this.camera.add(this.lights);
    this.scene.add(this.fills);
  }

  get animations() {
    return this.clips.length;
  }

  private makeRenderer() {
    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      antialias: this.settings.aa,
      alpha: false,
      powerPreference: "high-performance",
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(this.canvas.width, this.canvas.height, false);
    // Image-based light: a neutral studio room (Three's RoomEnvironment), prefiltered once.
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.env?.dispose();
    this.env = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();
    this.scene.environment = this.env;
  }

  /** Antialiasing can only be chosen when a renderer is made: a new canvas and renderer. */
  rebuild(canvas: HTMLCanvasElement) {
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.canvas = canvas;
    this.makeRenderer();
    this.applyLook();
  }

  async load(url: string) {
    const draco = new DRACOLoader().setDecoderPath("/decoders/draco/");
    const ktx2 = new KTX2Loader().setTranscoderPath("/decoders/basis/").detectSupport(this.renderer);
    const loader = new GLTFLoader().setDRACOLoader(draco).setKTX2Loader(ktx2).setMeshoptDecoder(MeshoptDecoder);
    let gltf: GLTF;
    try {
      gltf = await loader.loadAsync(url);
    } finally {
      draco.dispose();
      ktx2.dispose();
    }
    const root = gltf.scene ?? gltf.scenes[0];
    if (!root) throw new Error("the file has no scene");
    // Centre the model on the origin; frame its bounding sphere.
    root.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(root, true);
    if (box.isEmpty()) throw new Error("the file has no visible geometry");
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    const pivot = new THREE.Group();
    root.position.sub(sphere.center);
    pivot.add(root);
    this.scene.add(pivot);
    this.model = pivot;
    this.radius = Math.max(sphere.radius, 1e-6);
    this.triangles = 0;
    root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh || !m.geometry) return;
      const g = m.geometry;
      const n = g.index ? g.index.count : (g.attributes.position?.count ?? 0);
      const instances = (m as THREE.InstancedMesh).isInstancedMesh ? (m as THREE.InstancedMesh).count : 1;
      this.triangles += Math.floor(n / 3) * instances;
    });
    this.clips = gltf.animations ?? [];
    if (this.clips.length) {
      this.mixer = new THREE.AnimationMixer(root);
      for (const c of this.clips) this.mixer.clipAction(c).play();
    }
    this.applyLook();
    this.frame();
  }

  /** Lighting + background from the settings (live). */
  applyLook() {
    const s = this.settings;
    // Lights ride with the camera, so the model is lit the same from every angle.
    for (const g of [this.lights, this.fills])
      for (const l of [...g.children]) {
        g.remove(l);
        (l as THREE.Light).dispose?.();
      }
    // Positions in units of the camera distance (the group is scaled to it each frame), so
    // (x, y, -1.5) is behind the model. Every light aims at the centre (default target).
    const dir = (intensity: number, x: number, y: number, z: number) => {
      const l = new THREE.DirectionalLight(0xffffff, intensity);
      l.position.set(x, y, z);
      this.lights.add(l);
    };
    let envI = 1;
    let exposure = 1;
    switch (s.lighting) {
      case "studio": // soft room light + a key from the upper left
        envI = 1;
        dir(1.6, -0.6, 0.8, 0.4);
        break;
      case "showroom": // bright and even, like a car under a showroom ceiling
        envI = 1.6;
        exposure = 1.15;
        this.fills.add(new THREE.HemisphereLight(0xffffff, 0x202020, 1.2));
        dir(1.2, 0, 1, 0.3);
        break;
      case "night": // dark room, two bright rims from behind
        envI = 0.12;
        dir(5, 1.2, 0.5, -1.5);
        dir(5, -1.2, 0.5, -1.5);
        dir(0.25, 0, 0.3, 1);
        break;
      case "flat": // even, almost shadowless
        envI = 0.45;
        this.fills.add(new THREE.AmbientLight(0xffffff, 2.2));
        break;
    }
    this.scene.environmentIntensity = envI;
    this.renderer.toneMappingExposure = exposure;
    // Background.
    const col = BACKGROUNDS[s.background];
    if (col) {
      this.scene.background = new THREE.Color(col);
    } else {
      if (!this.gradient) {
        const c = document.createElement("canvas");
        c.width = 4;
        c.height = 256;
        const ctx = c.getContext("2d")!;
        const g = ctx.createLinearGradient(0, 0, 0, 256);
        g.addColorStop(0, "#2e2e2e");
        g.addColorStop(1, "#000000");
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, 4, 256);
        this.gradient = new THREE.CanvasTexture(c);
        this.gradient.colorSpace = THREE.SRGBColorSpace;
      }
      this.scene.background = this.gradient;
    }
    this.animationsOn(s.animation);
  }

  animationsOn(on: boolean) {
    if (!this.mixer) return;
    this.mixer.timeScale = on ? 1 : 0;
  }

  get animating() {
    return !!this.mixer && this.settings.animation;
  }

  setSize(w: number, h: number) {
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.frame();
  }

  /** The distance that fits the bounding sphere on screen (both ways), with a margin. */
  private frame() {
    const vfov = FOV * DEG;
    const hfov = 2 * Math.atan(Math.tan(vfov / 2) * this.camera.aspect);
    const fit = Math.min(vfov, hfov);
    this.frameDist = (this.radius / Math.sin(fit / 2)) * 1.08;
    this.camera.updateProjectionMatrix();
  }

  /** Put the camera where the orbit says and draw. */
  render(dt: number) {
    if (this.mixer && this.settings.animation) this.mixer.update(dt);
    const { yaw, pitch, zoom } = this.cam;
    const dist = this.frameDist * zoom;
    const cp = Math.cos(pitch);
    this.camera.position.set(dist * cp * Math.sin(yaw), dist * Math.sin(pitch), dist * cp * Math.cos(yaw));
    this.camera.near = Math.max(dist - this.radius * 1.5, dist / 200, 1e-4);
    this.camera.far = dist + this.radius * 3;
    this.camera.updateProjectionMatrix();
    this.camera.lookAt(0, 0, 0);
    this.lights.scale.setScalar(dist);
    this.renderer.render(this.scene, this.camera);
  }

  static clampPitch(p: number) {
    return Math.max(-PITCH_LIMIT, Math.min(PITCH_LIMIT, p));
  }

  dispose() {
    this.model?.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      m.geometry?.dispose();
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      for (const mat of mats) {
        if (!mat) continue;
        for (const v of Object.values(mat)) if ((v as THREE.Texture)?.isTexture) (v as THREE.Texture).dispose();
        mat.dispose();
      }
    });
    this.mixer?.stopAllAction();
    this.env?.dispose();
    this.gradient?.dispose();
    this.renderer.dispose();
    // Free the WebGL context now (a page only gets ~16 at once).
    this.renderer.forceContextLoss();
  }
}
