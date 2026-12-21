// Map tiles on the GPU for the Earth. Rust (tiles.rs) downloads and caches them on disk; here
// they're asked for only while on screen (coarse ones first), turned into textures, faded in
// over the coarser picture, and the least recently drawn are freed past a budget.

export type LayerName = "day" | "night";

export const LAYER_MAX_Z: Record<LayerName, number> = { day: 14, night: 8 };

/** How long a sharper tile takes to fade in over the coarser one under it. */
export const FADE_S = 0.4;
/** Tile textures kept on the GPU (both layers): ~350 KB each with mipmaps. */
const MAX_TEXTURES = 420;
/** Downloads/decodes at once. */
const MAX_LOADING = 8;

export interface Tile {
  key: string;
  layer: LayerName;
  z: number;
  x: number;
  y: number;
  tex: WebGLTexture | null;
  state: "loading" | "ready" | "failed";
  /** performance.now() when it became ready (fade-in starts). */
  readyAt: number;
  /** Frame number it was last drawn with (or asked for). */
  used: number;
  failedAt: number;
  /** Night tiles keep their pixels, to build a copy with a border from the neighbours. */
  bmp: ImageBitmap | null;
  /** That copy (PAD px of the neighbours round it), made when zoomed in far enough to need it. */
  padded: WebGLTexture | null;
}

/** Border round a padded tile (smooth sampling reaches 2 texels out). */
export const PAD = 2;

export const tileKey = (layer: LayerName, z: number, x: number, y: number) => `${layer}/${z}/${y}/${x}`;

export class TileStore {
  private tiles = new Map<string, Tile>();
  private wanted = new Map<string, { layer: LayerName; z: number; x: number; y: number; prio: number }>();
  private loading = 0;
  private aniso: { ext: EXT_texture_filter_anisotropic; max: number } | null = null;
  frame = 0;
  /** Off for the thumbnail (base maps only). */
  online = true;
  disposed = false;

  constructor(
    private gl: WebGL2RenderingContext,
    private onLoaded: () => void,
  ) {
    const ext = gl.getExtension("EXT_texture_filter_anisotropic");
    if (ext) this.aniso = { ext, max: Math.min(8, gl.getParameter(ext.MAX_TEXTURE_MAX_ANISOTROPY_EXT) as number) };
  }

  get textures() {
    let n = 0;
    for (const t of this.tiles.values()) n += (t.tex ? 1 : 0) + (t.padded ? 1 : 0);
    return n;
  }

  get busy() {
    return this.loading > 0 || this.wanted.size > 0;
  }

  /** The tile if it's ready to draw (marks it used this frame). */
  ready(layer: LayerName, z: number, x: number, y: number): Tile | null {
    const t = this.tiles.get(tileKey(layer, z, x, y));
    if (!t || t.state !== "ready") return null;
    t.used = this.frame;
    return t;
  }

  /** Ask for a tile (it loads after this frame's asks are sorted; lower prio first). */
  want(layer: LayerName, z: number, x: number, y: number, prio: number) {
    if (!this.online) return;
    const key = tileKey(layer, z, x, y);
    const t = this.tiles.get(key);
    if (t) {
      t.used = this.frame;
      if (t.state !== "failed" || performance.now() - t.failedAt < 30000) return;
      this.tiles.delete(key); // try a failed one again after a while (back online)
    }
    const w = this.wanted.get(key);
    if (!w || prio < w.prio) this.wanted.set(key, { layer, z, x, y, prio });
  }

  /** After a frame's asks: start the most wanted loads, free old textures. */
  endFrame() {
    const queue = [...this.wanted.entries()].sort((a, b) => a[1].prio - b[1].prio);
    this.wanted.clear();
    for (const [key, w] of queue) {
      if (this.loading >= MAX_LOADING) break;
      this.start(key, w.layer, w.z, w.x, w.y);
    }
    this.trim();
    this.frame++;
  }

  private start(key: string, layer: LayerName, z: number, x: number, y: number) {
    const t: Tile = { key, layer, z, x, y, tex: null, state: "loading", readyAt: 0, used: this.frame, failedAt: 0, bmp: null, padded: null };
    this.tiles.set(key, t);
    this.loading++;
    const fail = () => {
      t.state = "failed";
      t.failedAt = performance.now();
    };
    fetch(`http://tile.localhost/${layer}/${z}/${y}/${x}`)
      .then(async (r) => {
        if (!r.ok) return fail();
        const bmp = await createImageBitmap(await r.blob());
        if (this.disposed || this.tiles.get(key) !== t) return bmp.close();
        t.tex = this.upload(bmp);
        if (layer === "night") t.bmp = bmp;
        else bmp.close();
        t.state = "ready";
        t.readyAt = performance.now();
      })
      .catch(fail)
      .finally(() => {
        this.loading--;
        if (!this.disposed) this.onLoaded();
      });
  }

  private upload(src: TexImageSource): WebGLTexture {
    const gl = this.gl;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, src);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (this.aniso) gl.texParameterf(gl.TEXTURE_2D, this.aniso.ext.TEXTURE_MAX_ANISOTROPY_EXT, this.aniso.max);
    gl.bindTexture(gl.TEXTURE_2D, null);
    return tex;
  }

  /**
   * A copy of a (night) tile with a border taken from its 8 neighbours, so magnified far it
   * blends across tile edges instead of showing seams. Null until the neighbours are loaded
   * (it asks for them).
   */
  padded(t: Tile, prio: number): WebGLTexture | null {
    if (t.padded) return t.padded;
    if (!t.bmp) return null;
    const n = 2 ** t.z;
    const parts: { bmp: ImageBitmap; dx: number; dy: number }[] = [];
    let missing = false;
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        const nx = (((t.x + dx) % n) + n) % n;
        const ny = Math.max(0, Math.min(n - 1, t.y + dy));
        const nb = dx === 0 && dy === 0 ? t : this.ready(t.layer, t.z, nx, ny);
        if (!nb?.bmp) {
          this.want(t.layer, t.z, nx, ny, prio);
          missing = true;
        } else parts.push({ bmp: nb.bmp, dx, dy });
      }
    if (missing) return null;
    const size = 256 + 2 * PAD;
    const canvas = new OffscreenCanvas(size, size);
    const ctx = canvas.getContext("2d")!;
    for (const p of parts) ctx.drawImage(p.bmp, PAD + p.dx * 256, PAD + p.dy * 256);
    t.padded = this.upload(canvas);
    return t.padded;
  }

  /** Past the budget: free the textures drawn longest ago (never this frame's). */
  private trim() {
    let count = this.textures;
    if (count <= MAX_TEXTURES) return;
    const old = [...this.tiles.values()].filter((t) => t.tex && t.used < this.frame - 1).sort((a, b) => a.used - b.used);
    for (const t of old) {
      if (count <= MAX_TEXTURES * 0.9) break;
      this.gl.deleteTexture(t.tex);
      if (t.padded) this.gl.deleteTexture(t.padded);
      t.bmp?.close();
      this.tiles.delete(t.key);
      count--;
    }
  }

  dispose() {
    this.disposed = true;
    for (const t of this.tiles.values()) {
      if (t.tex) this.gl.deleteTexture(t.tex);
      if (t.padded) this.gl.deleteTexture(t.padded);
      t.bmp?.close();
    }
    this.tiles.clear();
  }
}
