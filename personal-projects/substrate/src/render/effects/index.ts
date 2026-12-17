// GPU post-processing stack (ASCII filters, colour grading, blur, ...).
// Each one implements `Effect` from ../types and is added to this list.
// Order = processing order (first runs first, last one draws to the screen).
// A typical effect: compileProgram(gl, FULLSCREEN_VERT, myFragmentShader) in init(),
// then in apply(): bindTarget(gl, output), bind `input` to a sampler, drawArrays(TRIANGLES, 0, 3).
import type { Effect } from "../types";

export function createEffects(): Effect[] {
  return [];
}
