// Media sources: turn a media file into a texture the pipeline can use.
//
//  image  — png/jpg/webp/gif/bmp/avif, uploaded once (still: no continuous frames).
//  video  — mp4/webm/..., always muted; uploads only when the video has a new frame.
//  shader — .glsl/.frag in Shadertoy style: `void mainImage(out vec4 fragColor, in vec2 fragCoord)`
//           with iResolution, iTime, iTimeDelta, iFrame, iMouse.
//  scene  — .js module: `export default function ({ canvas, THREE, width, height }) {
//             return { render(time, dt, view), resize(w, h), dispose(), interactive } }`
//           or a built-in scene (render/scenes/builtin.ts, ids "builtin:...").
import { mediaUrl, type MediaItem } from "../../bridge";
import type { Source } from "../types";
import { EmptySource } from "./empty";
import { ImageSource } from "./image";
import { SceneSource } from "./scene";
import { ShaderSource } from "./shader";
import { VideoSource, type LoopBlend } from "./video";
import { CUBE_ID, EARTH_ID, PLANET_ID, PlanetSource, type SceneSettings } from "../scenes/builtin";
import { EarthSource } from "../scenes/earth/source";
import { CubeSource } from "../scenes/cube/source";

export function createSource(item: MediaItem | null, onVideoEnd?: () => void, loopBlend?: LoopBlend, scene?: SceneSettings): Source {
  if (!item) return new EmptySource();
  if (item.id === PLANET_ID) return new PlanetSource(scene);
  if (item.id === CUBE_ID) return new CubeSource(scene);
  if (item.id === EARTH_ID) return new EarthSource(scene);
  const url = mediaUrl(item);
  switch (item.kind) {
    case "image":
      return new ImageSource(url);
    case "video":
      return new VideoSource(url, onVideoEnd, loopBlend);
    case "shader":
      return new ShaderSource(url);
    case "scene":
      return new SceneSource(url, scene);
    default:
      return new EmptySource(); // a folder is never shown itself
  }
}
