// Hard cut: nothing, then everything. Instant (no duration or easing to set).
import { shaderFx } from "../lib";

export default shaderFx({
  id: "cut",
  name: "hard_cut",
  order: 60,
  kind: "reveal",
  duration: 0,
  instant: true,
  params: [],
  frag: /* glsl */ `void main() { o = texture(u_input, v_uv) * step(0.999, u_p); }`,
});
