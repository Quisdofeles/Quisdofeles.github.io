// Crossfade: the image fades up from black (as an exit: down to black).
import { shaderFx } from "../lib";

export default shaderFx({
  id: "crossfade",
  name: "crossfade",
  order: 50,
  kind: "reveal",
  duration: 600,
  params: [],
  frag: /* glsl */ `void main() { o = texture(u_input, v_uv) * u_p; }`,
});
