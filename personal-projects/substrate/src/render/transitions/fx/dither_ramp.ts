// Dither resolution ramp: the image resolves from huge dither dots down to fine ones,
// zooming the wallpaper's own dither layer (its scale) if it has one. See ../ramp.ts.
import { rampTransition } from "../ramp";

const PATTERNS = ["bayer_2", "bayer_4", "bayer_8", "blue_noise"];

export default rampTransition({
  id: "dither_ramp",
  name: "dither_ramp",
  order: 12,
  effect: "dither",
  sizeKey: "scale",
  start: 48,
  end: { min: 1, max: 8, default: 2 },
  // Its own pass (a wallpaper without a dither layer) uses this pattern and palette.
  params: [
    { key: "pattern", type: "select", options: PATTERNS, default: "bayer_4" },
    { key: "colors", type: "range", min: 2, max: 16, step: 1, default: 4 },
  ],
  own: (p) => ({ pattern: String(p.pattern ?? "bayer_4"), colors: Number(p.colors ?? 4) }),
});
