# Substrate:.

A live wallpaper for Windows, built with Tauri 2. It sits behind the desktop icons on every monitor, plays images, videos, GLSL shaders and Three.js scenes through a WebGL2 pipeline, and you control it by clicking directly on the wallpaper.

## Using it

- Press a side mouse button (back or forward) over the wallpaper: the media carousel opens, with the control card under it. **// configure** has **./effects ./modules**; **// display** sets the current media to **fill**, **fit** or **stretch** (stretch spans all monitors). Press it again to close.
- In the carousel: Scroll or click side cards to browse, click the centre card to apply. **./delete** under it sends that file to the Recycle Bin (asks once). **+ add_media** copies files into `%USERPROFILE%\Substrate`.
- **./effects** opens the effect library: click a preset to apply it to every monitor. **+ new** / **./edit** open the mixer: the wallpaper comes in front of your apps so you can type, and every change shows live. A preset is a stack of layers (ascii, pixelate, led_matrix, dither, scanlines_crt, grain, bloom_glow, chromatic_aberration, color, vignette), each with opacity and a blend mode.
- **./modules** dims the wallpaper and shows the module library on that monitor: add or remove modules (wordmark, date_time, weather, diagnostics (with network), now_playing, calendar with holidays, focus_timer), drag them where you like, and set the cards' corner radius with a slider. Every module is a small card of the same height; modules that touch merge into one card (any shape: L, Z, even a ring) with dividers between them. The library row scrolls with the wheel or its <- -> arrows. Each monitor keeps its own layout.
- **Ctrl+Alt+Space** brings the wallpaper in front of all windows; press it again to send it back.
- Weather uses Windows location (or an approximate IP location if that's off) and Open-Meteo. CPU temperature asks for admin once (PawnIO driver + a silent helper task).
- When a game or other app is fullscreen, the wallpaper pauses. The tray menu has the pause options, the light ring setting, the media folder, Start with Windows, and updates.

## How it's organised

| Where | What |
| --- | --- |
| `src/main.ts` | One wallpaper window: pill, panels, mixer, modules, the shared setup, Stretch spanning. |
| `src/render/` | WebGL2 pipeline: source → fit → effect passes → transition → screen (`compositor.ts`). |
| `src/render/sources/` | Image, video, shader (Shadertoy-style `mainImage`) and scene (JS module) sources. |
| `src/render/effects/` | Effect layers (one file per effect in `fx/`), the layer stack and blend pass. Presets in `src/effects/`. |
| `src/render/transitions/` | Transitions (parked; media switches crossfade). |
| `src/ui/` | Design system (styles.css, term.ts), pill, libraries, mixer, media carousel. |
| `src/modules/` | Modules (one file each in `list/`), the grid, drag and edit mode. |
| `src-tauri/src/desktop.rs` | Win32 code: the desktop layer behind the icons, monitors and work areas, fullscreen detection, front mode. |
| `src-tauri/src/wallpaper.rs` | Keeps the wallpaper windows attached through monitor, taskbar and Explorer changes. Handles auto-pause. |
| `src-tauri/src/input.rs` | Forwards mouse input from the bare desktop to the wallpaper. |
| `src-tauri/src/media.rs` | Media folder, thumbnails, the `media://` file server (with CORS, for WebGL). |
| `src-tauri/src/metrics.rs`, `sensors.rs` | Widget numbers: CPU, RAM, NVIDIA GPU via NVML, CPU temperature via PawnIO. |
| `src-tauri/src/weather.rs` | Weather (and the city) for the weather module. |
| `src-tauri/src/lib.rs` | Tray menu, settings, hotkey, start with Windows. |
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
