// Media library on the page side: listing, labels, and thumbnail generation.
// Thumbnails are made once per file (in the page, no extra tools needed) and cached on disk.
import { api, mediaUrl, type MediaItem } from "../bridge";
import { FullscreenPass } from "../render/gl";
import { wrapShader } from "../render/sources/shader";

const THUMB_W = 1280;

/** One line of terminal text under the centre card: "// video | 0:32 | 1920x1080". */
export function subtitle(item: MediaItem): string {
  const m = item.meta ?? {};
  const size = m.width && m.height ? ` | ${m.width}x${m.height}` : "";
  switch (item.kind) {
    case "video": {
      const d = m.duration ?? 0;
      const len = d ? ` | ${Math.floor(d / 60)}:${String(Math.round(d % 60)).padStart(2, "0")}` : "";
      return `// video${len}${size}`;
    }
    case "image":
      return `// image${size}`;
    case "shader":
      return "// shader | live";
    case "scene":
      return "// 3d_scene | live";
    case "model": {
      const t = m.triangles;
      const tris = t == null ? "" : ` | ${t >= 1e6 ? (t / 1e6).toFixed(1) + "m" : t >= 1000 ? Math.round(t / 1000) + "k" : t}_tris`;
      return `// 3d_model${tris}${m.animations ? " | animated" : ""}`;
    }
    case "folder":
      return `// presentation | ${item.size} item${item.size === 1 ? "" : "s"}`;
  }
}

async function toJpeg(draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void, w: number, h: number) {
  const scale = THUMB_W / w;
  const canvas = document.createElement("canvas");
  canvas.width = THUMB_W;
  canvas.height = Math.max(1, Math.round(h * scale));
  draw(canvas.getContext("2d")!, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", 0.88));
  return blob ? new Uint8Array(await blob.arrayBuffer()) : null;
}

/** Make (and cache) a thumbnail for one item. Returns the thumbnail path, or null. */
export async function makeThumb(item: MediaItem): Promise<string | null> {
  try {
    if (item.kind === "image") {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.src = mediaUrl(item);
      await img.decode();
      const jpeg = await toJpeg((c, w, h) => c.drawImage(img, 0, 0, w, h), img.naturalWidth, img.naturalHeight);
      if (!jpeg) return null;
      item.meta = { width: img.naturalWidth, height: img.naturalHeight };
      return await api.saveThumb(item.id, item.stamp, jpeg, item.meta);
    }
    if (item.kind === "video") {
      const v = document.createElement("video");
      v.muted = true;
      v.crossOrigin = "anonymous";
      v.preload = "auto";
      v.src = mediaUrl(item);
      await new Promise<void>((ok, fail) => {
        v.addEventListener("loadedmetadata", () => ok(), { once: true });
        v.addEventListener("error", () => fail(new Error("unsupported video")), { once: true });
      });
      v.currentTime = Math.min(1.5, v.duration * 0.1);
      await new Promise<void>((ok) => v.addEventListener("seeked", () => ok(), { once: true }));
      const jpeg = await toJpeg((c, w, h) => c.drawImage(v, 0, 0, w, h), v.videoWidth, v.videoHeight);
      item.meta = { duration: v.duration, width: v.videoWidth, height: v.videoHeight };
      v.removeAttribute("src");
      v.load();
      if (!jpeg) return null;
      return await api.saveThumb(item.id, item.stamp, jpeg, item.meta);
    }
    if (item.kind === "shader") {
      // Draw one frame of the shader (a few seconds in) into a small throwaway canvas.
      const code = (await (await fetch(mediaUrl(item))).text()).replace(/^\uFEFF/, "");
      const canvas = document.createElement("canvas");
      canvas.width = THUMB_W;
      canvas.height = Math.round((THUMB_W * 9) / 16);
      const gl = canvas.getContext("webgl2", { preserveDrawingBuffer: true, antialias: false });
      if (!gl) return null;
      try {
        const pass = new FullscreenPass(gl, wrapShader(code));
        gl.viewport(0, 0, canvas.width, canvas.height);
        pass.draw(gl, {}, { iResolution: [canvas.width, canvas.height, 1], iTime: 3, iTimeDelta: 1 / 60, iMouse: [0, 0, 0, 0] }, null);
        const jpeg = await toJpeg((c, w, h) => c.drawImage(canvas, 0, 0, w, h), canvas.width, canvas.height);
        pass.dispose(gl);
        if (!jpeg) return null;
        item.meta = {};
        return await api.saveThumb(item.id, item.stamp, jpeg, item.meta);
      } finally {
        gl.getExtension("WEBGL_lose_context")?.loseContext();
      }
    }
    if (item.kind === "model") {
      // One still frame from the default view, studio light (the viewer is loaded lazily).
      const { ModelViewer } = await import("../render/model/viewer");
      const { DEFAULT_MODEL } = await import("../render/sources/model");
      const canvas = document.createElement("canvas");
      canvas.width = THUMB_W;
      canvas.height = Math.round((THUMB_W * 9) / 16);
      const viewer = new ModelViewer(canvas, { ...DEFAULT_MODEL, animation: false });
      try {
        await viewer.load(mediaUrl(item));
        viewer.setSize(canvas.width, canvas.height);
        viewer.render(0);
        const jpeg = await toJpeg((c, w, h) => c.drawImage(canvas, 0, 0, w, h), canvas.width, canvas.height);
        if (!jpeg) return null;
        item.meta = { triangles: viewer.triangles, animations: viewer.animations };
        return await api.saveThumb(item.id, item.stamp, jpeg, item.meta);
      } finally {
        viewer.dispose();
      }
    }
  } catch (err) {
    console.warn("[substrate] thumbnail failed for", item.id, err);
  }
  return null; // scenes: the card shows a label instead
}
