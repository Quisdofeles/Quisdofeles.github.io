// Glyph atlas for ASCII-style effects and transitions.
//
// Renders a row of characters (ordered dark → bright) into a texture once. An ASCII
// shader then, per cell: samples the source colour, picks a glyph by brightness, looks up
// the glyph's pixel in the atlas, and tints it with the source colour.
//
//   const atlas = createGlyphAtlas(gl, { chars: " .:-=+*#%@", cell: 32 });
//   // shader: uniform sampler2D u_atlas; uniform float u_glyphCount; ...
//   //   float index = floor(luma * (u_glyphCount - 1.0) + 0.5);
//   //   vec2 atlasUV = vec2((index + cellUV.x) / u_glyphCount, cellUV.y);

export interface GlyphAtlas {
  texture: WebGLTexture;
  /** Number of glyphs (laid out left → right in a single row). */
  count: number;
  /** Cell size in atlas pixels. */
  cell: number;
  dispose(gl: WebGL2RenderingContext): void;
}

export interface GlyphAtlasOptions {
  /** Characters ordered from darkest (emptiest) to brightest (fullest). */
  chars: string;
  /** Cell size in pixels (square). Larger = crisper when cells are drawn big. */
  cell?: number;
  font?: string;
}

export function createGlyphAtlas(gl: WebGL2RenderingContext, opts: GlyphAtlasOptions): GlyphAtlas {
  const chars = [...opts.chars];
  const cell = opts.cell ?? 32;
  const canvas = document.createElement("canvas");
  canvas.width = cell * chars.length;
  canvas.height = cell;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "#fff";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = opts.font ?? `${Math.round(cell * 0.9)}px "Cascadia Mono", Consolas, monospace`;
  chars.forEach((c, i) => ctx.fillText(c, i * cell + cell / 2, cell / 2 + cell * 0.04));

  const texture = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.bindTexture(gl.TEXTURE_2D, null);

  return {
    texture,
    count: chars.length,
    cell,
    dispose: (g) => g.deleteTexture(texture),
  };
}
