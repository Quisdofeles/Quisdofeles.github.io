// Placeholder effect pass: copies the input unchanged. Also the template for new passes.
import { FullscreenPass } from "../gl";
import type { Pass, PassContext } from "../types";

const FRAG = /* glsl */ `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;
uniform sampler2D u_input;
void main() {
  outColor = texture(u_input, v_uv);
}`;

export class PassThrough implements Pass {
  readonly name = "pass-through";
  readonly animated = false;
  private pass: FullscreenPass | null = null;

  init(gl: WebGL2RenderingContext) {
    this.pass = new FullscreenPass(gl, FRAG);
  }

  render(gl: WebGL2RenderingContext, ctx: PassContext) {
    this.pass!.draw(gl, { u_input: ctx.input }, {}, ctx.output);
  }

  dispose(gl: WebGL2RenderingContext) {
    this.pass?.dispose(gl);
  }
}
