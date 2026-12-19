// ASCII resolution ramp: the image resolves from huge ASCII cells down to fine ones.
// See ../ramp.ts (shared with matrix_ramp).
import { rampTransition } from "../ramp";

export default rampTransition({ id: "ascii_ramp", name: "ascii_ramp", order: 10, effect: "ascii" });
