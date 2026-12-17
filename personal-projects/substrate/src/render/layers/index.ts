// Visual sources go here (shaders, Three.js scenes, video textures).
// Each one implements `Layer` from ../types and is added to this list.
// Order = draw order (first is at the back).
//
// Notes for later:
// - Three.js: create `new THREE.WebGLRenderer({ canvas, context: gl })` inside init(),
//   render into a THREE.WebGLRenderTarget, and call renderer.resetState() after drawing
//   so the rest of the pipeline sees a clean GL state.
// - Video: upload frames with gl.texImage2D(..., videoElement) inside
//   video.requestVideoFrameCallback so the GPU only works when a new frame exists.
import type { Layer } from "../types";

export function createLayers(): Layer[] {
  return [];
}
