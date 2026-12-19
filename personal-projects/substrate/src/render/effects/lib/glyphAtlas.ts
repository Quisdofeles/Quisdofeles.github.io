// Glyph atlas for ASCII-style effects.
//
// Draws a set of characters into one texture row, once. Characters are sorted by how much
// ink they have (emptiest first), so ANY set — including one typed in the mixer — maps
// dark → bright correctly. The measured coverage goes along (ASCII cycling uses it). The ASCII shader then picks a glyph per cell by brightness:
//
//   float index = floor(level * (u_count - 1.0) + 0.5);
//   vec2 atlasUV = vec2((index + cellUV.x) / u_count, cellUV.y);

export interface GlyphAtlas {
  texture: WebGLTexture;
  /** Number of glyphs (laid out left → right in a single row, emptiest first). */
  count: number;
  /** Share of its cell each glyph covers (0..1), in atlas order (emptiest first). */
  coverage: number[];
  dispose(gl: WebGL2RenderingContext): void;
}

export interface GlyphAtlasOptions {
  chars: string;
  /** CSS font family list. */
  family: string;
  /** Cell height ÷ width. */
  aspect: number;
}

const CELL_W = 40;

export function createGlyphAtlas(gl: WebGL2RenderingContext, opts: GlyphAtlasOptions): GlyphAtlas {
  // Unique characters, always with a blank first.
  const unique = [...new Set([" ", ...opts.chars])];
  const cellW = CELL_W;
  const cellH = Math.round(CELL_W * opts.aspect);
  const canvas = document.createElement("canvas");
  canvas.width = cellW * unique.length;
  canvas.height = cellH;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "#fff";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  // Fit the glyph to the cell: as tall as the cell allows, but never wider than it.
  const size = Math.min(cellH * 0.86, cellW * 1.55);
  ctx.font = `${Math.round(size)}px ${opts.family}`;
  unique.forEach((c, i) => ctx.fillText(c, i * cellW + cellW / 2, cellH / 2 + size * 0.04));

  // Ink per glyph → order emptiest → fullest.
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  const ink = unique.map((_, i) => {
    let sum = 0;
    for (let y = 0; y < cellH; y += 2)
      for (let x = 0; x < cellW; x += 2) sum += data[(y * canvas.width + i * cellW + x) * 4];
    return sum;
  });
  const order = unique.map((_, i) => i).sort((a, b) => ink[a] - ink[b]);
  const samples = Math.ceil(cellH / 2) * Math.ceil(cellW / 2) * 255;
  const coverage = order.map((i) => ink[i] / samples);

  const sorted = document.createElement("canvas");
  sorted.width = canvas.width;
  sorted.height = canvas.height;
  const sctx = sorted.getContext("2d")!;
  order.forEach((from, to) => sctx.drawImage(canvas, from * cellW, 0, cellW, cellH, to * cellW, 0, cellW, cellH));

  const texture = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, sorted);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.bindTexture(gl.TEXTURE_2D, null);

  return { texture, count: unique.length, coverage, dispose: (g) => g.deleteTexture(texture) };
}
