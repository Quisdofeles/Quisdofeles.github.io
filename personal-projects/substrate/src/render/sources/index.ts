// Media sources: turn a media file into a texture the pipeline can use.
//
//  image  — png/jpg/webp/gif/bmp/avif, uploaded once (still: no continuous frames).
//  video  — mp4/webm/..., always muted; uploads only when the video has a new frame.
//  shader — .glsl/.frag in Shadertoy style: `void mainImage(out vec4 fragColor, in vec2 fragCoord)`
//           with iResolution, iTime, iTimeDelta, iFrame, iMouse.
//  scene  — .js module: `export default function ({ canvas, THREE, width, height }) {
//             return { render(time, dt), resize(w, h), dispose() } }`
import { mediaUrl, type MediaItem } from "../../bridge";
import type { Source } from "../types";
import { EmptySource } from "./empty";
import { ImageSource } from "./image";
import { SceneSource } from "./scene";
import { ShaderSource } from "./shader";
import { VideoSource, type LoopBlend } from "./video";

export function createSource(item: MediaItem | null, onVideoEnd?: () => void, loopBlend?: LoopBlend): Source {
  if (!item) return new EmptySource();
  const url = mediaUrl(item);
  switch (item.kind) {
    case "image":
      return new ImageSource(url);
    case "video":
      return new VideoSource(url, onVideoEnd, loopBlend);
    case "shader":
      return new ShaderSource(url);
    case "scene":
      return new SceneSource(url);
    default:
      return new EmptySource(); // a folder is never shown itself
  }
}
