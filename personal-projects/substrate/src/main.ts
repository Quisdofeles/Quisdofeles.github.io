// Entry point for one wallpaper window (one per monitor).
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { Pipeline } from "./render/pipeline";
import { createLayers } from "./render/layers";
import { createEffects } from "./render/effects";

const canvas = document.getElementById("stage") as HTMLCanvasElement;
const pipeline = new Pipeline(canvas, createLayers(), createEffects());

// Block the context menu and text selection: this window lives behind the desktop.
window.addEventListener("contextmenu", (e) => e.preventDefault());

async function boot() {
  const win = getCurrentWebviewWindow();
  // Register the listener first, then ask for the current state, so nothing is missed.
  await win.listen<boolean>("substrate:paused", (e) => pipeline.setPaused(e.payload));
  const paused = await invoke<boolean>("wallpaper_ready");
  pipeline.setPaused(paused);
  await pipeline.start();
}

boot().catch((err) => console.error("Substrate failed to start", err));
