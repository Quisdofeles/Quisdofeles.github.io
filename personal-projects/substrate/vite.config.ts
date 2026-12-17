import { defineConfig } from "vite";

// Tauri expects a fixed dev port and a modern target (WebView2 is Chromium).
export default defineConfig({
  clearScreen: false,
  server: { port: 1420, strictPort: true },
  build: { target: "chrome120", outDir: "dist", emptyOutDir: true, chunkSizeWarningLimit: 1000 },
});
