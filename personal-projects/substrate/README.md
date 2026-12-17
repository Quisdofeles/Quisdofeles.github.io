# Substrate:.

A live wallpaper for Windows, built with Tauri 2. It sits behind the desktop icons on every monitor, plays images, videos, GLSL shaders and Three.js scenes through a WebGL2 pipeline, and you control it by clicking directly on the wallpaper.

## Using it

- **Middle-click** the wallpaper (or click **media** in the bottom-right corner) to open the media carousel. Scroll or click side cards to browse, click the centre card to apply, and click empty space to close. The **+ add media** card copies files into `%USERPROFILE%\Substrate`.
- Under the carousel, pick how the media fits: **Fill**, **Fit** or **Stretch**. Stretch spreads the media across all monitors as one picture. Fill and Fit mirror it on every monitor.
- The frame is two strips of dark glass floating over the media. All monitors share one setup: media, **effect**, **transition** and **widgets**. Click **widgets**, click a slot in a strip, and pick Brand or System data (CPU, GPU, memory, video memory and storage).
- **Ctrl+Alt+Space** brings the wallpaper in front of all windows; press it again to send it back.
- CPU temperature (inside System data) asks for admin once. That one prompt installs the PawnIO driver, copies a small helper to `C:\Program Files\Substrate`, and registers a Task Scheduler task. After that the helper starts silently, with no window, whenever Substrate runs.
- When a game or other app is fullscreen, the wallpaper pauses. The tray menu has the pause options, the media folder, Start with Windows, and updates.

## How it's organised

| Where | What |
| --- | --- |
| `src/main.ts` | One wallpaper window: frame, widgets, pickers, the shared setup, and Stretch spanning. |
| `src/render/` | WebGL2 pipeline: source → fit → effect passes → transition → screen (`compositor.ts`). |
| `src/render/sources/` | Image, video, shader (Shadertoy-style `mainImage`) and scene (JS module) sources. |
| `src/render/effects/` | Effect presets: stacks of shader passes. `lib/glyphAtlas.ts` is ready for ASCII effects. |
| `src/render/transitions/` | Transitions: blend the outgoing and incoming frames over time. |
| `src/ui/` | Frame layout, the media carousel, glass panels. |
| `src/widgets/` | Frame widgets: Brand, and System data (CPU, GPU, memory, video memory and storage on one line). |
| `src-tauri/src/desktop.rs` | Win32 code: the desktop layer behind the icons, monitors and work areas, fullscreen detection, front mode. |
| `src-tauri/src/wallpaper.rs` | Keeps the wallpaper windows attached through monitor, taskbar and Explorer changes. Handles auto-pause. |
| `src-tauri/src/input.rs` | Forwards mouse input from the bare desktop to the wallpaper. |
| `src-tauri/src/media.rs` | Media folder, thumbnails, the `media://` file server (with CORS, for WebGL). |
| `src-tauri/src/metrics.rs`, `sensors.rs` | Widget numbers: CPU, RAM, NVIDIA GPU via NVML, CPU temperature via PawnIO. |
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
