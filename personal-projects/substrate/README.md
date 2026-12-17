# Substrate:.

A live wallpaper host for Windows, built with Tauri 2. It puts one borderless window on each monitor, behind the desktop icons, and renders it with a WebGL2 pipeline. Right now the pipeline only draws black.

## How it's organised

| Where | What |
| --- | --- |
| `src/render/layers/` | Visual sources: shaders, Three.js scenes, video textures. Empty for now. |
| `src/render/effects/` | GPU post-processing stack, such as ASCII filters. Empty for now. |
| `src/render/pipeline.ts` | Draws layers, then effects, then the screen. Renders only on demand, stops while paused, and supports an fps cap and render scale. |
| `src-tauri/src/desktop.rs` | Win32 code: the desktop layer behind the icons, monitors, fullscreen detection. |
| `src-tauri/src/wallpaper.rs` | Keeps one window per monitor attached, through monitor changes, sleep/wake and Explorer restarts. Handles auto-pause. |
| `src-tauri/src/lib.rs` | Tray menu, settings, start with Windows. |
| `src-tauri/src/updates.rs` | Self-update from GitHub Releases. |

Settings are stored in `%APPDATA%\io.github.quisdofeles.substrate\settings.json`.

## Develop

```
npm install
npx tauri dev
```

## Release

```
powershell -ExecutionPolicy Bypass -File scripts/release.ps1 0.2.0
```

The script builds and signs the installer on this PC (about 1–2 minutes), pushes the tag `substrate-v0.2.0`, and publishes a GitHub Release with the installer, its `.sig` signature and `latest.json`. Installed copies update themselves on their next launch, or when you click Check for updates in the tray.

The updater signing key is not in this repo. It lives in `%USERPROFILE%\.tauri\`, and the GitHub secrets `SUBSTRATE_SIGNING_KEY` and `SUBSTRATE_SIGNING_KEY_PASSWORD` hold a copy. Those secrets are used by the backup workflow (`.github/workflows/substrate-release.yml` at the repo root), which you run by hand from the Actions tab if this PC isn't available.
