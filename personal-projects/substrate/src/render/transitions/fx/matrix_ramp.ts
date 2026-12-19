// Matrix resolution ramp: the image resolves from huge matrix shapes down to fine ones,
// zooming the wallpaper's own matrix layer if it has one. See ../ramp.ts.
import { MATRIX_SHAPES } from "../../effects/fx/matrix";
import { rampTransition } from "../ramp";

export default rampTransition({
  id: "matrix_ramp",
  name: "matrix_ramp",
  order: 11,
  effect: "matrix",
  // Its own pass (a wallpaper without a matrix layer) uses this shape.
  params: [{ key: "shape", type: "select", options: [...MATRIX_SHAPES], default: "circle" }],
  own: (p) => ({ shape: String(p.shape ?? "circle") }),
});
