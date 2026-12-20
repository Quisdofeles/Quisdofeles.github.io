// The cube as Three.js draws it: 26 rounded black cubies with small gaps, glossy stickers,
// soft studio light (a room environment for reflections) and rim lights from behind so the
// edges catch light against the black, and a soft halo of each sticker's own colour (v0.14, user
// asked: effects on top read better with less dead black). The halo doesn't depend on the light
// (a lit-brightness bloom blew the lit side out and left the shaded ones bare): the stickers are
// drawn flat at quarter size, blurred, and added. Loaded only while the cube is shown.
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { ShaderPass } from "three/examples/jsm/postprocessing/ShaderPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { FullScreenQuad } from "three/examples/jsm/postprocessing/Pass.js";

const BLUR = new THREE.ShaderMaterial({
  uniforms: { tSrc: { value: null }, uStep: { value: new THREE.Vector2() } },
  vertexShader: "varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }",
  fragmentShader: `
    uniform sampler2D tSrc; uniform vec2 uStep; varying vec2 vUv;
    void main() {
      vec4 c = texture2D(tSrc, vUv) * 0.1964825501511404;
      c += (texture2D(tSrc, vUv + uStep * 1.411764705882353) + texture2D(tSrc, vUv - uStep * 1.411764705882353)) * 0.2969069646728344;
      c += (texture2D(tSrc, vUv + uStep * 3.2941176470588234) + texture2D(tSrc, vUv - uStep * 3.2941176470588234)) * 0.09447039785044732;
      c += (texture2D(tSrc, vUv + uStep * 5.176470588235294) + texture2D(tSrc, vUv - uStep * 5.176470588235294)) * 0.010381362401148057;
      gl_FragColor = c;
    }`,
  depthTest: false,
  depthWrite: false,
});
const ADD_GLOW = {
  uniforms: { tDiffuse: { value: null }, tGlow: { value: null }, uStrength: { value: 0 } },
  vertexShader: "varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
  fragmentShader: `
    uniform sampler2D tDiffuse; uniform sampler2D tGlow; uniform float uStrength; varying vec2 vUv;
    void main() { vec4 b = texture2D(tDiffuse, vUv); // Screen-like: the halo lights the dark around the stickers, not the stickers themselves.
      gl_FragColor = vec4(b.rgb + texture2D(tGlow, vUv).rgb * uStrength * max(vec3(0.0), 1.0 - b.rgb * 1.6), b.a); }`,
};
import { parse, type Face, type Move } from "./model";

export type StickerStyle = "classic" | "grayscale" | "neon";

/** The camera and the cube's own drift for one frame. */
export interface CubeFrame {
  yaw: number;
  pitch: number;
  zoom: number;
  /** Idle spin so far, radians. */
  spin: number;
  /** Sticker glow, 0 = none (1 = default). */
  glow?: number;
  /** The layer turning right now (0..1 of the way), if any. */
  turning: { move: Move; t: number } | null;
}

// Sticker colours by the side they start on (+x R, -x L, +y U, -y D, +z F, -z B).
const PALETTES: Record<StickerStyle, Record<Face, number>> = {
  classic: { U: 0xffd200, D: 0xf4f4f4, F: 0x00a651, B: 0x0051ba, L: 0xb8000c, R: 0xff4f00 },
  grayscale: { U: 0xc8c8c8, D: 0xf6f6f6, F: 0x5a5a5a, B: 0x2c2c2c, L: 0x434343, R: 0x8e8e8e },
  neon: { U: 0xfff200, D: 0xffffff, F: 0x00ff66, B: 0x1e6bff, L: 0xff1a4a, R: 0xff7a00 },
};

const AXIS: Record<Face, { axis: "x" | "y" | "z"; layer: number; sign: number }> = {
  R: { axis: "x", layer: 1, sign: -1 },
  L: { axis: "x", layer: -1, sign: 1 },
  U: { axis: "y", layer: 1, sign: -1 },
  D: { axis: "y", layer: -1, sign: 1 },
  F: { axis: "z", layer: 1, sign: -1 },
  B: { axis: "z", layer: -1, sign: 1 },
};
const VEC = { x: new THREE.Vector3(1, 0, 0), y: new THREE.Vector3(0, 1, 0), z: new THREE.Vector3(0, 0, 1) };

/** Angle of a move, radians (clockwise seen from that side). */
export const moveAngle = (m: Move) => AXIS[m.face].sign * (Math.PI / 2) * (m.turns === 3 ? -1 : m.turns);

/** Smooth start and stop for a layer turn. */
export const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

interface Cubie {
  obj: THREE.Object3D;
  /** Where it sits now and how it's turned (no animation). */
  base: THREE.Matrix4;
}

function roundedSquare(size: number, r: number) {
  const h = size / 2;
  const s = new THREE.Shape();
  s.moveTo(-h + r, -h);
  s.lineTo(h - r, -h);
  s.quadraticCurveTo(h, -h, h, -h + r);
  s.lineTo(h, h - r);
  s.quadraticCurveTo(h, h, h - r, h);
  s.lineTo(-h + r, h);
  s.quadraticCurveTo(-h, h, -h, h - r);
  s.lineTo(-h, -h + r);
  s.quadraticCurveTo(-h, -h, -h + r, -h);
  return new THREE.ShapeGeometry(s, 6);
}

export class CubeView {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(30, 16 / 9, 0.1, 100);
  private root = new THREE.Group();
  private cubies: Cubie[] = [];
  private stickerMats = new Map<Face, THREE.MeshPhysicalMaterial>();
  private disposables: { dispose(): void }[] = [];
  private style: StickerStyle = "classic";
  private composer: EffectComposer;
  private addGlow: ShaderPass;
  private glowA = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType });
  private glowB = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType });
  private quad = new FullScreenQuad(BLUR);
  /** Flat colours for the halo pass: each sticker's own, the bodies black (they hide what's behind). */
  private flat = new Map<THREE.Mesh, { lit: THREE.Material; flat: THREE.Material }>();
  private flatMats = new Map<Face, THREE.MeshBasicMaterial>();
  private glow = -1;

  constructor(readonly canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(1);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.scene.background = new THREE.Color(0x000000);
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const room = new RoomEnvironment();
    const env = pmrem.fromScene(room, 0.04).texture;
    room.dispose();
    pmrem.dispose();
    this.scene.environment = env;
    this.scene.environmentIntensity = 0.55;
    this.disposables.push(env);

    // Key from the front top right, soft fill, and two rim lights from behind.
    const key = new THREE.DirectionalLight(0xffffff, 2.2);
    key.position.set(4, 6, 7);
    const fill = new THREE.DirectionalLight(0xdfe6ff, 0.5);
    fill.position.set(-6, 1, 4);
    const rim1 = new THREE.DirectionalLight(0xffffff, 3.2);
    rim1.position.set(-5, 4, -7);
    const rim2 = new THREE.DirectionalLight(0xe8f0ff, 2.2);
    rim2.position.set(6, -3, -6);
    this.scene.add(key, fill, rim1, rim2);

    const body = new THREE.MeshPhysicalMaterial({ color: 0x0b0b0c, roughness: 0.42, metalness: 0, clearcoat: 0.35, clearcoatRoughness: 0.3 });
    const bodyFlat = new THREE.MeshBasicMaterial({ color: 0x000000 });
    this.disposables.push(bodyFlat, this.glowA, this.glowB, this.quad);
    const box = new RoundedBoxGeometry(0.95, 0.95, 0.95, 4, 0.1);
    const sticker = roundedSquare(0.8, 0.13);
    this.disposables.push(body, box, sticker);
    for (const f of ["U", "D", "F", "B", "L", "R"] as Face[]) {
      const m = new THREE.MeshPhysicalMaterial({ roughness: 0.16, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.06 });
      this.stickerMats.set(f, m);
      const flat = new THREE.MeshBasicMaterial();
      this.flatMats.set(f, flat);
      this.disposables.push(m, flat);
    }
    const faces: { f: Face; n: THREE.Vector3 }[] = [
      { f: "R", n: new THREE.Vector3(1, 0, 0) },
      { f: "L", n: new THREE.Vector3(-1, 0, 0) },
      { f: "U", n: new THREE.Vector3(0, 1, 0) },
      { f: "D", n: new THREE.Vector3(0, -1, 0) },
      { f: "F", n: new THREE.Vector3(0, 0, 1) },
      { f: "B", n: new THREE.Vector3(0, 0, -1) },
    ];
    for (let x = -1; x <= 1; x++)
      for (let y = -1; y <= 1; y++)
        for (let z = -1; z <= 1; z++) {
          if (!x && !y && !z) continue;
          const obj = new THREE.Group();
          const bodyMesh = new THREE.Mesh(box, body);
          this.flat.set(bodyMesh, { lit: body, flat: bodyFlat });
          obj.add(bodyMesh);
          for (const { f, n } of faces) {
            if (n.x * x + n.y * y + n.z * z !== 1) continue; // only the outside faces
            const s = new THREE.Mesh(sticker, this.stickerMats.get(f)!);
            this.flat.set(s, { lit: s.material as THREE.Material, flat: this.flatMats.get(f)! });
            s.position.copy(n).multiplyScalar(0.478);
            s.lookAt(n.clone().multiplyScalar(2));
            obj.add(s);
          }
          obj.matrixAutoUpdate = false;
          const base = new THREE.Matrix4().makeTranslation(x, y, z);
          obj.matrix.copy(base);
          this.root.add(obj);
          this.cubies.push({ obj, base });
        }
    this.scene.add(this.root);
    // The lit cube (antialiased), plus the halo, then tone mapping.
    const target = new THREE.WebGLRenderTarget(canvas.width, canvas.height, { type: THREE.HalfFloatType, samples: 4 });
    this.composer = new EffectComposer(this.renderer, target);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.addGlow = new ShaderPass(ADD_GLOW);
    this.addGlow.uniforms.tGlow.value = this.glowA.texture;
    this.composer.addPass(this.addGlow);
    this.composer.addPass(new OutputPass());
    this.setStyle("classic");
    this.setGlow(1);
  }

  setStyle(style: StickerStyle) {
    this.style = style;
    const pal = PALETTES[style];
    for (const [f, m] of this.stickerMats) {
      m.color.setHex(pal[f]);
      m.emissive.setHex(pal[f]);
      m.roughness = style === "neon" ? 0.3 : 0.16;
      this.flatMats.get(f)!.color.setHex(pal[f]);
    }
    const g = this.glow;
    this.glow = -1;
    this.setGlow(g < 0 ? 1 : g);
  }

  private setGlow(g: number) {
    if (Math.abs(g - this.glow) < 0.005) return;
    this.glow = g;
    const neon = this.style === "neon";
    for (const m of this.stickerMats.values()) m.emissiveIntensity = neon ? 1.6 : 0;
    this.addGlow.uniforms.uStrength.value = (neon ? 0.75 : 0.42) * g;
    this.addGlow.enabled = g > 0.01;
  }

  get stickerStyle() {
    return this.style;
  }

  setSize(w: number, h: number) {
    this.renderer.setSize(w, h, false);
    this.composer.setSize(w, h);
    const gw = Math.max(1, Math.round(w / 4));
    const gh = Math.max(1, Math.round(h / 4));
    this.glowA.setSize(gw, gh);
    this.glowB.setSize(gw, gh);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  /** Back to solved, then these moves without animation. */
  reset(moves: Move[]) {
    let i = 0;
    for (let x = -1; x <= 1; x++)
      for (let y = -1; y <= 1; y++)
        for (let z = -1; z <= 1; z++) {
          if (!x && !y && !z) continue;
          this.cubies[i++].base.makeTranslation(x, y, z);
        }
    for (const m of moves) this.bake(m);
    for (const c of this.cubies) c.obj.matrix.copy(c.base);
  }

  private inLayer(c: Cubie, m: Move) {
    const a = AXIS[m.face];
    const p = new THREE.Vector3().setFromMatrixPosition(c.base);
    return Math.round(p[a.axis]) === a.layer;
  }

  /** A finished move: turn its layer for good (snapped to the grid, so no drift builds up). */
  bake(m: Move) {
    const rot = new THREE.Matrix4().makeRotationAxis(VEC[AXIS[m.face].axis], moveAngle(m));
    for (const c of this.cubies) {
      if (!this.inLayer(c, m)) continue;
      c.base.premultiply(rot);
      const e = c.base.elements;
      for (let k = 0; k < 16; k++) e[k] = Math.round(e[k]);
      c.obj.matrix.copy(c.base);
    }
  }

  render(f: CubeFrame) {
    // The turning layer, part of the way round.
    const turn = f.turning;
    const rot = turn ? new THREE.Matrix4().makeRotationAxis(VEC[AXIS[turn.move.face].axis], moveAngle(turn.move) * ease(turn.t)) : null;
    for (const c of this.cubies) {
      if (rot && this.inLayer(c, turn!.move)) c.obj.matrix.multiplyMatrices(rot, c.base);
      else c.obj.matrix.copy(c.base);
      c.obj.matrixWorldNeedsUpdate = true;
    }
    // Idle drift: round and round, tipping now and then so the top and bottom show too.
    const a = f.spin;
    this.root.rotation.set(0.55 * Math.sin(a * 0.31), a, 0.3 * Math.sin(a * 0.19 + 1.0));
    if (f.glow !== undefined) this.setGlow(f.glow);
    const d = 10.5 * f.zoom;
    const cp = Math.cos(f.pitch);
    this.camera.position.set(d * cp * Math.sin(f.yaw), d * Math.sin(f.pitch), d * cp * Math.cos(f.yaw));
    this.camera.lookAt(0, 0, 0);
    if (this.addGlow.enabled) this.renderGlow();
    this.composer.render();
  }

  /** The halo: stickers flat at quarter size, blurred wide (two rounds each way). */
  private renderGlow() {
    const r = this.renderer;
    for (const [mesh, m] of this.flat) mesh.material = m.flat;
    const env = this.scene.environment;
    this.scene.environment = null;
    r.setRenderTarget(this.glowA);
    r.clear();
    r.render(this.scene, this.camera);
    this.scene.environment = env;
    for (const [mesh, m] of this.flat) mesh.material = m.lit;
    const w = this.glowA.width;
    const h = this.glowA.height;
    for (const spread of [1.4, 3.2]) {
      BLUR.uniforms.tSrc.value = this.glowA.texture;
      BLUR.uniforms.uStep.value.set(spread / w, 0);
      r.setRenderTarget(this.glowB);
      this.quad.render(r);
      BLUR.uniforms.tSrc.value = this.glowB.texture;
      BLUR.uniforms.uStep.value.set(0, spread / h);
      r.setRenderTarget(this.glowA);
      this.quad.render(r);
    }
    r.setRenderTarget(null);
  }

  dispose() {
    for (const d of this.disposables) d.dispose();
    this.composer.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
  }
}

/** The carousel card: a part-scrambled cube, three sides showing. */
export async function cubeThumb(): Promise<string | null> {
  const canvas = document.createElement("canvas");
  canvas.width = 1280;
  canvas.height = 720;
  const v = new CubeView(canvas);
  try {
    v.setSize(1280, 720);
    v.reset(parse("R U2 F' L D B2 R' U F2"));
    v.render({ yaw: 0.65, pitch: 0.5, zoom: 1, spin: 0, turning: { move: parse("U")[0], t: 0.3 } });
    const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, "image/jpeg", 0.88));
    return blob ? URL.createObjectURL(blob) : null;
  } finally {
    v.dispose();
  }
}
