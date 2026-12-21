# Substrate:.

A live wallpaper for Windows, built with Tauri 2. It sits behind the desktop icons on every monitor, plays images, videos, GLSL shaders and Three.js scenes (plus a built-in ringed planet, a self-solving puzzle cube and a streaming 3D Earth you can turn and zoom with the mouse) through a WebGL2 pipeline, and you control it by clicking directly on the wallpaper.

## Using it

- Press a side mouse button (back or forward) over the wallpaper: the media carousel opens, with the control card under it (**// configure ./effects ./transitions ./modules**). Press it again to close.
- In the carousel: Scroll or click side cards to browse, click the centre card to apply. **./settings** under it opens that wallpaper's own settings: its effect, its entrance and exit transitions, how they connect (**sequence** through black, or **overlap** by a percentage) and its fit (**fill**, **fit**, **stretch**: stretch spans all monitors). **./delete** sends the file to the Recycle Bin (asks once). **+ add_media** copies files into `%USERPROFILE%\Substrate`.
- **Presentations**: build them in the carousel: **./add_to** under a wallpaper puts it in a presentation (or **+ new_presentation**), without using extra disk space; inside one, **+ add_media** adds files straight to it and **./remove** takes one out; a presentation's card has **./rename** and **./delete**. Each is a folder inside `%USERPROFILE%\Substrate` and shows up as a stacked card. Click it to start it (every monitor shows the same item and switches together), or **./open** it to browse its items. Its **./settings** tab picks the transition between items (or each wallpaper's own), the cycle time (30s, 1m, 5m, 15m, 1h, or the <- -> steppers), in order or shuffle, and whether videos play to their end. Cycling stops while the wallpaper is paused.
- **./effects** is where effect presets are made and edited: pick a card, then **./edit** (the mixer), **./duplicate** or **./delete**; **+ new**. The mixer brings the wallpaper in front of your apps so you can type, and every change shows live. A preset is a stack of layers (ascii, matrix, dither, halftone, scanlines_crt, grain, bloom_glow, chromatic_aberration, color, vignette), each with opacity and a blend mode. Editing a preset changes every wallpaper that uses it. Every slider has a motion toggle `[~]`: the setting then moves by itself around its value (smooth, drift, pulse or step, with speed, amount and offset).
- **./transitions** is the same for transition presets: **./preview** plays one on the wallpaper (exit, then entrance), and the editor sets each layer's start (with or after the previous one), duration, easing and settings, and can move the wallpaper's own effect settings over time. A preset is written as an entrance; as an exit it plays backwards. Starters: ascii_ramp, matrix_ramp, dither_ramp, glitch_slice, noise_dissolve, scan_wipe, crossfade, hard_cut, light_burn, crt_power (it powers off differently from how it powers on).
- **./modules** dims the wallpaper and shows the module library on that monitor: add or remove modules (wordmark, date_time, weather, diagnostics (with network), now_playing, calendar with holidays, focus_timer), drag them where you like, and set the cards' corner radius with a slider. Every module is a small card of the same height; modules that touch merge into one card (any shape: L, Z, even a ring) with dividers between them. The library row scrolls with the wheel or its <- -> arrows. Each monitor keeps its own layout.
- **Ctrl+Alt+Space** brings the wallpaper in front of all windows; press it again to send it back.
- Weather uses Windows location (or an approximate IP location if that's off) and Open-Meteo. CPU temperature asks for admin once (PawnIO driver + a silent helper task).
- When a game or other app is fullscreen on every screen, the wallpaper pauses. While any screen still shows it, all screens keep playing together, so videos stay in step. The tray menu has the pause options, the light ring setting, the media folder, Start with Windows, and updates.

## How it's organised

| Where | What |
| --- | --- |
| `src/main.ts` | One wallpaper window: pill, panels, mixer, modules, per-wallpaper settings, presentations, Stretch spanning. |
| `src/render/` | WebGL2 pipeline: source → fit → effect passes → transition → screen (`compositor.ts`). |
| `src/render/sources/` | Image, video, shader (Shadertoy-style `mainImage`) and scene (JS module) sources. |
| `src/render/scenes/` | Interactive 3D: the orbit camera (drag, wheel, glide, auto-rotate), built-in scenes, the ringed planet and the puzzle cube (`cube/`: model, layer-by-layer solver, worker with the cubejs two-phase solver) and the Earth (`earth/`: tile quadtree globe, tile store, tour, live sun). |
| `src/render/effects/` | Effect layers (one file per effect in `fx/`), the layer stack and blend pass. Presets in `src/effects/`. |
| `src/render/transitions/` | Transitions (one file per transition in `fx/`), the preset player and effect-setting animation. Presets in `src/transitions/`. |
| `src/ui/` | Design system (styles.css, term.ts), pill, libraries, mixer, transition editor, media carousel and its settings panel, pointer. |
| `src/modules/` | Modules (one file each in `list/`), the grid, drag and edit mode. |
| `src-tauri/src/desktop.rs` | Win32 code: the desktop layer behind the icons, monitors and work areas, fullscreen detection, front mode. |
| `src-tauri/src/wallpaper.rs` | Keeps the wallpaper windows attached through monitor, taskbar and Explorer changes. Handles auto-pause. |
| `src-tauri/src/input.rs` | Tracks the mouse with Raw Input and sends it to the page as events when it's over bare desktop (not over icons or windows). A low-level mouse hook takes left drags from Explorer while modules are arranged. |
| `src-tauri/src/media.rs` | Media folder (and its presentation folders), thumbnails, the `media://` file server (with CORS, for WebGL). |
| `src-tauri/src/presentation.rs` | The presentation clock: moves every monitor to the next item together. |
| `src-tauri/src/metrics.rs`, `sensors.rs` | Widget numbers: CPU, RAM, NVIDIA GPU via NVML, CPU temperature via PawnIO. |
| `src-tauri/src/taskbar.rs` | The taskbar module: reads the Windows taskbar (UI Automation), launches / focuses / minimizes apps, opens Start, Search, hidden icons and quick settings, app icons. |
| `src-tauri/src/tiles.rs` | Earth imagery: the `tile` protocol, downloads EOX / NASA GIBS tiles once and keeps them in a capped disk cache. |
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
