// The transitions library: how new media (or a new effect) arrives.
// A transition receives the outgoing and incoming *finished* frames (after effects), so any
// transition works with any effect. See ../types.ts → TransitionDef.
//
// Coming next (each is one file implementing TransitionDef):
// - ASCII resolution ramp: render `to` through an ASCII pass whose cell size steps from huge
//   down to final as progress → 1 (uses ../effects/lib/glyphAtlas.ts), then plain media.
// - Glitch slice wipe: offset horizontal bands of `from`/`to` by noise(band, time), revealing `to`.
// - Dissolve into characters: per cell, `from` turns into a glyph, drifts and fades as `to` appears.
// - Scatter and rebuild: instanced particles (gl.drawArraysInstanced) sample `to`, fly in from
//   random positions and settle into their pixel by progress.
import type { TransitionDef } from "../types";
import { FullscreenPass } from "../gl";

const CROSSFADE = /* glsl */ `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;
uniform sampler2D u_from;
uniform sampler2D u_to;
uniform float u_progress;
uniform bool u_hasFrom;
void main() {
  vec4 a = u_hasFrom ? texture(u_from, v_uv) : vec4(0.0, 0.0, 0.0, 1.0);
  vec4 b = texture(u_to, v_uv);
  float t = smoothstep(0.0, 1.0, u_progress);
  outColor = mix(a, b, t);
}`;

export const TRANSITIONS: TransitionDef[] = [
  {
    id: "cut",
    name: "Cut",
    duration: 0,
    create: (gl) => {
      const pass = new FullscreenPass(gl, CROSSFADE);
      return {
        render: (g, ctx) => pass.draw(g, { u_from: ctx.from, u_to: ctx.to }, { u_progress: 1, u_hasFrom: false }, ctx.output),
        dispose: (g) => pass.dispose(g),
      };
    },
  },
  {
    id: "crossfade",
    name: "Crossfade",
    duration: 900,
    create: (gl) => {
      const pass = new FullscreenPass(gl, CROSSFADE);
      return {
        render: (g, ctx) =>
          pass.draw(
            g,
            { u_from: ctx.from ?? ctx.to, u_to: ctx.to },
            { u_progress: ctx.progress, u_hasFrom: ctx.from !== null },
            ctx.output,
          ),
        dispose: (g) => pass.dispose(g),
      };
    },
  },
];

export const DEFAULT_TRANSITION = "crossfade";

export function findTransition(id: string | undefined): TransitionDef {
  return TRANSITIONS.find((t) => t.id === id) ?? TRANSITIONS.find((t) => t.id === DEFAULT_TRANSITION)!;
}
