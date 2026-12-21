# Substrate:. — notes for Claude

A live wallpaper for Windows (Tauri 2 + WebGL2). It sits behind the desktop icons on every
monitor and is controlled by clicking directly on the wallpaper. Read README.md for the file
map and how to run/release. This file holds the rules that aren't obvious from the code.

## Design system (locked — match it exactly, don't improvise)

- **Grayscale UI only.** White, grays, black. No colour anywhere in the UI; the wallpaper is
  the only colour on screen. (Effect settings may produce colour — that's wallpaper, not UI.)
- **Two fonts.**
  - Thuast (`src/assets/fonts/Thuast.otf`, demo licence from Glyphstyle): ONLY big numbers
    and the wordmark — date number, month, time, temperature, stat values, `SUBSTRATE:.`.
  - Share Tech Mono (`@fontsource/share-tech-mono`): everything else.
- **Size contrast is the look**: huge display numbers next to tiny (13px) mono labels
  (modules: 12px, see Modules).
  Nothing medium-sized.
- **Terminal text.** Every small label reads like code: lowercase, snake_case, programming
  symbols dimmer (`--ink-sym`, 38% white) than words (`--ink-word`, 66% white). Always build
  labels with `term()` / `setTerm()` from `src/ui/term.ts`, never plain text.
  Examples: `// thursday`, `> local_time`, `[pm]`, `@shiremanstown_`, `~ partly_cloudy`,
  `hi:38° | lo:27°`, `// system.monitor [live]`.
- **Commands.** Buttons read like commands: `./effects`; the active/open one reads `> effects`.
  Option chips show the chosen one in brackets: `[classic]`. Toggles: `[x] invert` / `[ ] invert`.
  Every command button shows a dim rimmed box on hover, app-wide (`.cmd.hov::after` in
  styles.css; v0.11.1 user asked: like the chosen-option box `.ws-pin`, replacing the underline).
- **Thuast digits slant up to 0.22em past their width** (measured), and are proportional ("1"
  is narrow): every `.module .display` has 0.22em right padding (not when nothing follows it),
  and a card must fit its WIDEST value, not today's: date_time fits 12:33 and MAR 23, weather
  shrinks 3-character temps (100, -12). The clock's [pm] overlapped twice before this.
- **Library rows scroll**: `libraries.ts → scrollable` gives wheel + `<-` `->` clicks, a
  `// scroll <- [..####....] ->` cue (hidden when everything fits) and faded edges.
- **Smoky glass** (`.glass` in styles.css) on every card and panel:
  - background `rgba(12,12,14,.46)`, `backdrop-filter: blur(var(--glass-blur)) saturate(140%)`
  - `--glass-blur` = 0.45 × the ASCII cell width in CSS px when an ASCII layer is on
    (so glyphs behind glass stay distinct but unreadable), else 1.5px. Set in `main.ts → setGlassBlur`.
  - 1px rim from a masked gradient (not a border): bright top-left and bottom-right, faint between.
  - inset top highlight `0 1px 0 rgba(255,255,255,.22)`, shadow `0 20px 44px rgba(0,0,0,.40)`.
  - radius 22px on cards, 19px on the control pill.
  - Blur must only exist while visible (hidden things use `visibility:hidden` or are removed).
- **Light ring** around the screen edge: a tray setting, OFF by default (`ui.ring`).
- The design reference is the screenshot the user designed in chat: wordmark top left (now on a glass card, user asked in v0.5), date_time + weather top right, system monitor bottom left.

## Interaction rules

- **Input behind the icons (v0.10, fixes hover flicker + icons vanishing).** Never post mouse
  messages to the WebView: Chromium cross-checks them with the real cursor (posted moves →
  instant WM_MOUSELEAVE, hover flickered; posted clicks → it focused itself, activating the
  wallpaper and raising it above the icons). Rust (`input.rs`) tracks the mouse with Raw Input,
  decides what's under it (`desktop.rs → under`: app window / desktop icon / bare desktop;
  icon rects read from Explorer's list view, cached) and sends `substrate:pointer` events
  only over bare desktop. `ui/pointer.ts` turns them into DOM events and draws hover as the
  `.hov` class. **CSS never uses `:hover`; never use `<input type=range>`** (use
  `controls.ts → Slider`): neither works from synthetic events. Real mouse events are ignored
  unless the window is in front (Ctrl+Alt+Space, mixer). The wallpaper must never change its
  place in the window stack; `wallpaper.rs` logs if the 1s safety net ever has to fix it.

- **Click-only everywhere, except the effect mixer.** The mixer is the only place typing is
  allowed: opening it brings that monitor's wallpaper window in front of all apps
  (`api.setFront(true)` → `Command::SetFront`), closing sends it back behind the icons.
- A side mouse button (back or forward) opens the media carousel AND the control card under
  it (no hover reveal, no ./media button: the user removed both). Press again to close
  everything; closing the carousel hides the card too. NOT middle-click: the user's middle
  button often never reached raw input, so they chose the side buttons in v0.6.
- Control card (`src/ui/pill.ts`), bottom centre. One labelled row, the label a step dimmer than
  the commands: `// configure  ./effects ./transitions ./modules`. Fit moved to each wallpaper's
  ./settings in v0.10 (user asked). Hidden while a library, the mixer, the transition editor,
  the carousel's settings panel or module edit mode is open (panels must never overlap).
- A side-button press reaches the page as a `substrate:summon` event from Rust (never posted:
  Chromium would navigate back/forward; the page also preventDefaults buttons 3/4), plus the
  DOM mousedown when the page gets it directly; `main.ts → summon` takes one press once.
  No pointer move is posted with it. Raw input stays registered while paused, so it works with
  a fullscreen app on the other monitor. Forwarded button state uses GetAsyncKeyState (the
  input thread's own key state is stale).
- Media switcher (coverflow): an endless ring both ways (v0.11.1, user asked; each card shown
  once at its nearest place round the ring, a card wrapping round jumps instead of sliding).
  The centred card IS the choice: leaving any way (click off, side button, Esc, click the
  centre card) applies it (`switcher.ts → applyShown`; `close(false)` leaves without).
  The caption's 3rd line shows its picks: `fx:bloom | in:quick_fade | out:ascii_ramp`. Under the centre
  card: `./settings ./delete`; `./delete` → `> confirm_delete` / `./keep` (file goes to the
  Recycle Bin, `media.rs → delete_media`). After `+ add_media` the carousel centres the new file with its ./settings open and a `> new_media` note (user asked). Thumbnails are 1280px wide (cache key suffix `-hd`).
- `./settings` (`ui/wallpaper_settings.ts`): a glass panel under the centre card; the carousel
  lifts to fit it. Tabs `[wallpaper]` (effect, entrance, exit, connect sequence|overlap with a
  <- N% -> stepper, fit, and for videos `// loop [x] blend <- 1.00s ->`), and `presentation` (folder card: only this tab; item in a folder: both).
  All chips, click-only; saves at once. The panel NEVER grows (user asked): preset rows (effect,
  entrance, exit, transition) pin the choice in a rimmed box (`.ws-pin`) and put the rest on
  one sideways-scrolling line (wheel, <- -> when they don't fit, faded edges); no row wraps.
  Video loop blend sits on the fit line.
- Presentations: a folder in the media folder (one level; ids "folder/file", `media.rs → safe_rel`).
  Folder card = its first 3 thumbs stacked; click (centred) starts it, `./open` browses, `<- back`.
  Built in the app (user asked): `./add_to` under a top-level wallpaper → a row of folders +
  `+ new_presentation` (auto `presentation_NN`); the item goes in as a HARD LINK (no extra space,
  copy if linking fails), the original stays. Inside a folder: `+ add_media` picks into it,
  `./remove` (Recycle Bin, the link only). Folder card: `./rename` (typing, window in front;
  Rust moves the folder's settings keys) and `./delete` (folder to the Recycle Bin).
  The clock is in Rust (`presentation.rs`): it writes the next item to `ui.monitors.all.media`,
  so monitors stay in sync (user asked); it stops only while EVERY wallpaper is paused
  (`AppState.all_paused`). videoToEnd: the page reports a video's loop (VideoSource onEnd).
- Module edit mode: the wallpaper dims (`.edit-dim`); the grid snaps but is NOT drawn (user
  asked). Drag modules (no overlap; no resizing since v0.8), `[x]` removes, the `// corner_radius` slider (0–40px,
  live, saved on release) in the library sets every module card's radius
  (`ui.look.radius` → `--mod-radius`), `> done` exits. A drag ends only on mouseup (the hooked
  button never shows in `buttons`/key state, so don't poll it). Drag works behind the icons because Rust installs a low-level mouse hook
  only while editing (`src-tauri/src/input.rs`), handing the left button to the page instead
  of Explorer (no selection rectangle).

## Removed: 3D models (user's decision, v0.12.1)

- v0.12.0 had .glb/.gltf model wallpapers (viewer, orbit, [model] settings tab). The user had
  them removed completely in v0.12.1: don't bring 3D models back unless they ask. The code is
  in git history (commit 113f287) if they ever do. JS scenes (.js/.mjs) are unrelated and stay.
- **The input thread must never hold a lock across a call that waits on another window**
  (SendMessageTimeout etc.): while it waits, Windows runs the LL mouse hook on that same
  thread, the hook takes the same path, and a non-reentrant Mutex deadlocks the thread for
  good: every click dead until restart (v0.14.0 with the cube; fixed in v0.14.1,
  `desktop.rs → icons::over_icon`). Check `SendMessageTimeoutW(` in the hang: the thread's
  window stops answering (SendMessageTimeout to the "SubstrateInput" window).
- Kept from that round: the LL hook's self-repair
  (`input.rs → heal_hook`: Windows silently drops a slow hook; it is put back and a stuck drag
  ended), plus no Explorer right-click menu over bare desktop while the hook is on (module
  edit mode), and clicks pass through while a popup menu is open.

## Interactive 3D scenes + built-in planet (v0.13, user asked; still no model import)

- `render/scenes/orbit.ts → Orbit`: the camera of an interactive scene. Left-drag on bare
  desktop turns it (past 6px; a quick click does nothing), the wheel zooms within
  [view] min/max, it glides after letting go, optional auto-rotate after 3s idle (off by
  default), worked out from Date.now so both monitors spin in step. Both screens turn
  together (user's choice): the touched window sends `scene_camera` (lib.rs) → others follow.
- The LL hook is on while an interactive scene shows (`main.ts → syncHook`), so no Explorer
  selection box or right-click menu over bare desktop then. Only 3D scenes take left/right
  clicks (user's rule); NOTHING new on the side buttons (they stay carousel only).
- JS scenes opt in: return `interactive: true`; `render(time, dt, view)` gets {yaw, pitch, zoom}.
- Built-in scenes (`render/scenes/builtin.ts`): ids `builtin:...` (a colon can't be in a
  file name), appended to `api.listMedia()`, thumbnail drawn in the page, no ./delete or
  ./add_to. The ringed planet (`planet.ts`): analytic ray vs sphere + ring plane in one
  shader, plus a quarter-size glow pass. The user's reference was an artist's piece
  (@patternflow.work): it's an original planet in that style, NOT a copy. User approved the look.
- Settings in `ui.wallpapers[id].scene` {view, params, motion}. ./settings tabs [view] (any
  scene) and [planet]: presets, two sliders a line with motion [~], and ONE motion line for
  the chosen setting (the panel never grows). Sliders preview live, save on release.
- Cost (2×2560×1440, RTX 5070): ~5.5% GPU, 60 fps both screens; heaviest stack 10.2%.
- v0.14: distant stars behind the planet (`stars` setting, 0 = none; user asked).

## Built-in puzzle cube (v0.14, user asked)

- `scenes/cube/`: model.ts (cubie model, Kociemba conventions, matches cubejs), human.ts
  (layer-by-layer: cross on the white D side, corners with R U R' U', middle inserts, then
  yellow cross / edges / corners / R' D' R D x2), solver.worker.ts ("fast" = cubejs, MIT,
  Kociemba two-phase, ~22 moves; "human" ~120), view.ts (Three.js, own canvas), source.ts.
- Always solves from the real state, never the scramble backwards. It scrambles ONLY when
  shaken (user asked; no auto-scramble, no rescramble timer): 4 quick direction changes in a
  drag (strokes > 45px, < 450ms apart, `source.ts → Swing`) = 14 moves, each more back-and-forth
  +3 (cap 30); or ./scramble. A calm drag only turns the view, a quick click does nothing
  (controls stay on the side button, user's rule). Solving starts 3s after the scramble ends;
  dragging never holds it up or pauses it (user asked). Unhurried: speed default 0.8 moves/s,
  each move = a turn (72% of the beat) + a short rest.
- Look: a soft halo of each sticker's own colour (`glow` setting): stickers drawn flat at
  quarter size, blurred, added screen-like so the colours don't wash out. NOT a brightness
  bloom (user: "way too bright"; it blew out the lit side). +2.3% GPU. Camera at 10.5 so the
  cube fills more of the screen.
- Both screens show the same cube: window `wall-N-0` leads (timeline, solver) and sends each
  move (`scene_event` → `substrate:scene`); others play them, ask for the state on start,
  and send shakes/./scramble to the leader.
- Draws nothing when still (spin 0, solved): 0 fps. Cost: ~9% GPU solving, both screens.
- Name is "puzzle_cube" (not the trademark).

## Built-in Earth (v0.16, user asked)

- `scenes/earth/`: globe.ts (quadtree of Web Mercator tiles on a unit sphere, 16×16 patches
  placed relative to the camera in doubles; caps past ±85.05° use the base maps), tiles.ts
  (TileStore: fetch, decode, LRU, 420 textures max, 0.4s fade from the parent tile), tour.ts
  (38 places), geo.ts (sun position), source.ts. Rust: `tiles.rs` (`http://tile.localhost/
  <layer>/<z>/<y>/<x>`, disk cache in the app cache dir, LRU by mtime, cap = the [earth] cache
  setting, default 1gb; failed tiles retried after 60s; `tile_stats`, `set_tile_cap`).
- Imagery (user chose EOX 2024): DAY = EOX Sentinel-2 cloudless 2024 at every zoom (to z14;
  NASA Blue Marble is much darker, zooming would jump colour). NIGHT = NASA GIBS VIIRS Black
  Marble 2016 (z8). Offline base maps = NASA GIBS, bundled in `src/assets/earth/` (day map's
  ocean recoloured to EOX's blue so the poles and unloaded areas match).
- **Credits are required and drawn on screen** (`.earth-credit`, bottom right, while the Earth
  shows): EOX's exact text whenever EOX tiles are drawn (licence CC BY-NC-SA 4.0, non-commercial:
  the app must stay free), plus NASA GIBS. Never remove it.
- Night up close (past z9) shapes the 500m lights with the day picture (urban = bright grey
  ground) so cities read as streets, warm; padded night tiles (2px from the 8 neighbours) and
  B-spline sampling remove seams/blocks. Clouds: procedural, drawn into a 2048×1024 map every 3s.
- Modes day | night | live (real sun, warm sunset band on the ground + in the atmosphere).
- Camera: yaw = longitude, pitch = latitude, zoom → altitude; drag speed scales with altitude
  so the land follows the pointer. Tour: worked out from Date.now (both screens fly the same
  tour with no messages), starts after 8s idle. Rules kept: a quick click does nothing; all
  screens pause together (the prompt asked otherwise, user's standing rules win).
- Cost (2×1440p, RTX 5070, whole app): globe 6.4%, city 6–7.6%, tour 7.8% GPU; ~750MB VRAM
  vs ~490MB for the planet. Still = 0 fps except a 20s tick in live mode.

## Removed: logo spin scene (user's decision, v0.16 work)

- A built-in logo spin (an SVG extruded in 9 materials) was built and dropped before release:
  the user didn't like it and doesn't want a logo in the app. Don't bring it back unless asked.

## What's shared and what's per monitor

- Shared by all monitors: the media and the running presentation (`ui.monitors.all`).
- Per wallpaper (media id): effect preset, entrance, exit, connect, overlap
  (`ui.wallpapers[id]`, v0.10: user wanted the effect picked per wallpaper; the old shared effect
  was copied to every wallpaper once, flag `wallpaperEffects`), fit (`ui.fit[id]`).
- Per presentation (folder): `ui.presentations[folder]` {transition, interval s, order, videoToEnd}.
- Per monitor: module layout (`ui.modules[<monitor key>]`, never `span:` keys).
- Stretch fit spans one window across all monitors; the effect is then one image.
- Fullscreen pause: every screen pauses together or none does (user's rule, v0.12.2). Default
  "Pause when every screen is covered" (`FullscreenPause::AllCovered`): while any wallpaper is
  visible all keep playing, so videos stay in step across screens. Never pause one screen
  alone: separate video players would drift apart. v0.12.0's per-screen setting reads as this.

## Effects (`src/render/effects/`)

- A preset is a stack of layers; a layer = effect id + on/off + opacity + blend
  (normal/add/screen/multiply/overlay) + params. Presets are plain JSON in `ui.presets`.
- **Every setting must stay animatable**: ranges are numbers, colours `#rrggbb`, selects are
  option strings, toggles booleans. Transitions and motion animate them: don't add settings
  that can't be interpolated or stepped.
- **Motion** (v0.11, `motion.ts`): every slider in the mixer (opacity too, key `@opacity`) has
  a `[~]` toggle; on, the setting moves around the slider's value (the centre): shape
  smooth|drift|pulse|step, speed (s per cycle, stepper), amount (± in the setting's units,
  a small slider, shown as a range), offset (stepper, 10%). Saved in `Layer.motion` with the
  preset. The thumb follows the live value, a faint band shows the range (mixer ticks ~30/s).
  Runs on the viewport clock (stops while paused, resumes where it was). Transitions read the
  MOVED value as their target (`compositor → movedLayers`), so handing back never jumps.
- **60 fps cap on everything** the wallpaper draws (user's rule, v0.11): `compositor.ts →
  MAX_FPS`; the frame loop skips refreshes until the next frame is due (fixed-step due times,
  so 165Hz averages exactly 60). Never draw faster; idle still draws nothing.
- matrix (v0.11, user asked): led_matrix + pixelate merged. Shapes circle square rounded
  triangle (mesh) diamond hexagon (honeycomb); cell_size, gap, led_shading, colors, glow,
  unlit. Old layers convert on load (`effects/presets.ts → migrateLayers`).
- ASCII: characters are sorted by measured ink (`glyphAtlas.ts`), always (user's choice).
  Cycling (cycle, cycle_neighbors, cycle_speed, cycle_sync): each cell flips among the N
  nearest in coverage, in the shader (lookup texture of window starts); blank cells stay
  blank. The atlas is sampled with `textureGrad` (fract seams drew faint lines before).
- scanlines_crt `roll_speed` scrolls the lines (user chose a setting over motion).
- halftone (v0.15, user asked): dots sized by brightness (invert = by darkness); shapes circle
  square line diamond; color_mode image | ink | cmyk (4 screens at 15/75/0/45° + angle, printed
  on `paper`). Each pixel checks its own cell and the 4 neighbours so big dots stay round and
  merge (one cell only clipped bright areas into squares). Starters halftone, newsprint
  (`flags.halftoneSeeded`).
- Adding an effect = one new file in `fx/` default-exporting an `EffectDef`
  (`lib/simple.ts → singlePass` for one-shader effects). The registry and the mixer pick it
  up automatically. Size settings are CSS px (multiply by `ctx.dpr`).
- Starter presets (`src/effects/presets.ts`) are copied in once (`ui.flags.presetsSeeded`),
  then they're ordinary user presets. Motion starters breathing, flicker, shimmer, signal:
  `flags.motionPresetsSeeded`.
- The mixer edits a draft live on the wallpaper; nothing is saved until `> save`.
- The effects and transitions libraries match (user asked): same 184px cards and gaps, same
  scroll cue, a dim hint line at the bottom of both. A card's rim is drawn by ::after above
  the preview (a canvas hid the picked card's rim before).
- `./effects` only makes and edits presets (click = pick, not apply); wallpapers choose theirs
  in ./settings. Editing a preset changes every wallpaper using it (user's model).

## Transitions (`src/render/transitions/`)

- Every switch plays the OLD wallpaper's exit and the NEW one's entrance; the old one's connect
  decides sequence (through black, user's choice) or overlap. Nothing set = a 400ms crossfade.
  Inside a presentation with its own transition, that one plays both ways.
- A preset (`ui.transitions`, auto-named `transition_NN`) is a list of layers in time order;
  each has start (with_previous | after_previous: user left it to me), duration, easing,
  params, and optional `animate` (moves a wallpaper effect setting from a value to its own).
  Written as an entrance; an exit plays it backwards. Kinds: reveal (black → shown) and resolve
  (changes the look; a preset with no reveal at 0 gets a short auto fade from black).
- ascii_ramp / matrix_ramp / dither_ramp (`ramp.ts`): animate the wallpaper's own ASCII /
  matrix cell size or dither scale if it has one, else run their own pass (matrix_ramp has a
  shape setting, dither_ramp pattern + colors) and fade to the image (user's choice).
- Adding a transition = one file in `fx/` (`lib.ts → shaderFx`). Starters (user's list, ONLY
  these): ascii_ramp, matrix_ramp (v0.11, user asked; `flags.matrixRampSeeded`), dither_ramp
  (v0.11.2, user asked; `flags.ditherRampSeeded`), glitch_slice,
  noise_dissolve, scan_wipe, crossfade, hard_cut, seeded once (`flags.transitionsSeeded`);
  light_burn + crt_power (v0.15, user asked; `flags.lightBurnSeeded`, `crtPowerSeeded`).
- light_burn: written as the entrance (white cools, brights first); exit = backwards (brights
  bloom out, burns to white). Own 1/8-size bloom passes. tint is a number (-1 cool, +1 warm).
- crt_power: the exit is NOT the entrance backwards (no static on the way out, the dot
  lingers): transitions get `ctx.exit` / `u_exit` for that. `./transitions` + editor mirror ./effects + mixer (editor in front).

## Modules (`src/modules/`)

- Add, remove, move, and one corner radius. **No resizing, ONE height, small near-square
  cards** (user asked: v0.8 one height, v0.9 "more square and way smaller", trimming text they
  don't need). Every module is `MODULE_ROWS` (7) rows tall (~153px; the ONE exception is the
  taskbar, 4 rows, user asked), widths 8–12 columns fit
  the content. Module text is 12px with details at 0.9em and big numbers at 3.5em (smaller
  than the rest of the app; the user OK'd it for modules). Check fits with worst-case values
  (12:33, 100°/-12°, freezing_rain, 100% everywhere): nothing may spill past the padding.
  Slack goes in one place (`margin-top:auto`).
  Grid (`layout.ts → gridFor`): cells of ~24px stretched per axis to fill the work area, so
  every gap is 16px, including module-to-screen-edge (the user wants even corners).
  Module cards are `.mod-card.glass` (not `.card`: that's the switcher's).
- **Touching modules merge into one card** (`merge.ts`), in every direction: Z, L, stairs,
  even an O with a hole. Boxes sharing an edge (not just a corner) group; the group's outline
  is traced on the cell grid and drawn as one glass shape (clip-path + SVG rim + blurred
  shadow); members lose their own glass (`.merged`). Each join gets a dotted divider in the
  gutter with small + joints at its ends. Corner-only (diagonal) contact stays separate.
- Old layouts convert once (`layout.ts → refit`; `fit` on a placed module: none = v0.6,
  1 = v0.7, 2 = v0.8, 3 = v0.9): new sizes, same nearest corner, stacks kept touching; `w`/`h` on old
  entries are ignored. `main.ts` saves the converted layout on load.
- Adding a module = one file in `list/` default-exporting a `ModuleDef`.
- Modules (one file each in `list/`, grid size w×h, all h 7 but the taskbar):
  - wordmark 12×7: `// live_wallpaper [v<version>]`, `SUBSTRATE:.` on ONE line (user asked), centred.
  - date_time 10×7 (id `datetime`; old date + clock merged into it, `layout.ts → migrate`):
    `// weekday  wk_N`, time + [pm] + seconds, `DEC 18` + share of the day, the day as a bar.
  - weather 10×7: `@city_` in the head; temp left; condition (own line, never clipped),
    hi/lo, feels, rain right; next 3 days along the bottom. No graph (user wanted simple).
  - diagnostics 14×7 (id stays `system` so layouts keep it; wider than the rest since v0.10.1, user asked): one line per reading: cpu, gpu,
    ram, vram, disk_c, down, up = label, ASCII bar, value, dim extra (temperature, total
    size, or bps). Uptime in the head (`./enable_temp` there instead while cpu temp is off).
    The network module was folded in here in v0.8 (user: "migrate", not a merged double
    card); down/up bars run against a decaying peak. Net from `metrics.rs → net_totals`.
  - now_playing 10×7: `> playing [app]`, logo + title/artist, time bar, ./prev ./pause ./next.
    Windows media controls (`nowplaying.rs`, GSMTC); logo of the site (browser tab, from
    every browser tab's title via UI Automation, so it works when the tab isn't the active one: the tab matching the track title, else the one marked "Audio playing"; Spotify web tabs read `song • artist`) or app, white, from `simple-icons` (`modules/logos.ts`).
  - calendar 8×7: `DEC` and a countdown to the next marked date (`• in_6d`, its name is the
    tooltip) in the head; 6-week grid fills the rest, other months' days faint. Major US
    holidays get a dot (computed per year, Easter included); the user's own dates (`ui.dates`,
    "MM-DD" → name, e.g. their birthday) get a ring (and `○` in the countdown). They live ONLY
    in the settings file: the repo is public, never put personal dates in code.
  - app_usage 10×7: Substrate's own cpu, gpu, ram, vram (app + its WebView2 processes,
    `app_usage.rs`: process times, private memory, GPU Engine / GPU Process Memory counters;
    sampled only while the module is shown) and this window's fps + ms per frame (0 = idle:
    drawing is on demand); head `live:N/M` = wallpaper windows running.
  - taskbar ?×4 (v0.17, user asked): LONG AND SKINNY, all apps in ONE row without scrolling, the
    card exactly as wide as its apps (user asked; `module-width` event → host.ts fitWidth →
    `layout.ts → liveWidths`, keeps its middle; the ONLY module whose width changes)
    (more apps than the screen holds scroll sideways). A MIRROR of the
    Windows taskbar on the wallpaper, NOT a replacement (user chose: a module you add/remove,
    Windows' taskbar stays; no clock or notifications). Apps on top; ALL text on a line below (user asked):
    `./start ./search` left; right: name slot (`[5_open]`, hover: `> google_chrome [2]`) |
    `./tray ^ net: vol: mic:`. Icons made grey in the page once (a CSS
    filter or canvas per icon cost +2.6% GPU over a moving wallpaper; now ~+0.5%).
    Rust `taskbar.rs` (own MTA thread, never the input thread): reads the real taskbar with
    UI Automation every 1.5s while shown, but ONLY for the app order and the network name: a
    full-screen game (or auto-hide) makes Windows unload the taskbar's buttons. That reading is
    saved to `taskbar.json` in the cache dir (none yet: the pinned .lnk files). Everything live
    is worked out without the taskbar (`own()`): open/active from the app windows (unpinned
    open apps appended, one per exe), volume from Core Audio, mic in use from the
    CapabilityAccessManager registry (LastUsedTimeStop 0).
    App buttons can't be invoked from outside, so a click does it itself: launch (pinned .lnk,
    else the Start menu's .lnk, else shell:AppsFolder\id), bring up, minimize if it was in
    front just before the click (clicking the wallpaper focuses the desktop: `Fg` remembers the
    app from 100ms samples; a minimized window keeps the focus but never counts as in front),
    next window if several. Windows → app matching: AUMID / package id / exe path, plus the
    pinned shortcut's target (squirrel `--processStart X.exe`) and the exe name vs the app
    name (Electron apps set their id in-process, unreadable); File Explorer = CabinetWClass.
    Start / Search / ^ / quick settings press the real buttons (Toggle / Invoke; Start and
    Search on the taskbar of the clicked monitor); unreadable: Win+B first, retry ~1s, then
    Win / Win+S / Win+A. Screenshots of the desktop must be DPI-aware (SetProcessDPIAware) or
    the taskbar and its panels are cut off (looked "hidden" in v0.17 testing).
  - focus_timer 9×7: click-only timer, lengths 1 5 10 15 [30] minutes (user's choice).
  - Starter layout: wordmark top left, date_time + weather stacked top right (merged),
    diagnostics bottom left (`layout.ts → defaultLayout`).
- **Every progress bar is ASCII** (user asked): `dom.ts → Bar`, `[█ █ █ ▓ ░ ░ ░]`. Full blocks
  for the fill, a shaded cell where it ends, dim light shade for the rest, cells a little apart
  so they read as characters. Blocks are Consolas (Share Tech Mono has none); the bar sizes its
  cell count to its width. Never add a plain CSS fill bar.
- Module pieces (`modules/dom.ts`): Bar (the ASCII bar), duration, clock.
  Shared CSS: `.hero` (big value left, details right), `.val`, `.side`, `.foot`.
- Metrics, weather and now-playing are only fetched while a module needs them and the wallpaper runs.
- Weather (`src-tauri/src/weather.rs`): Windows location → else IP location (BigDataCloud
  keyless client endpoint, also gives the city name) → Open-Meteo, °F, every 15 min.

## Not built yet (parked)

Modules beyond the starters.

## Working on it

- Test on both monitors. Dev runs share the real settings file
  (`%APPDATA%\io.github.quisdofeles.substrate\settings.json`): back it up before testing.
- A dev build can't run next to the installed copy (single-instance). For testing before a
  release, quit it without asking (user said so); reinstall/restart it after.
- Videos (`sources/video.ts`): no blend = the browser's own loop (measured ~1 extra frame;
  a second player started at the end stalled ~250ms). Loop blend = a second player started
  `length` s before the end, crossfaded. Best export: H.264 MP4, 2560×1440 (or 5120×1440 for
  stretch), 30 or 60 fps (never above 60: drawing is capped), yuv420p, no audio, faststart.
- `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9333 npx tauri dev` lets you
  screenshot and drive the wallpaper pages over the DevTools protocol.
- **The CSP in tauri.conf.json only applies to the built app, never to `tauri dev`**: v0.16.0 shipped with the Earth dead (fetch of its own assets and tile.localhost blocked). Anything new the page fetches goes in `connect-src`; before releasing a feature that loads new things, run `npx tauri build --no-bundle` and test that exe.
- Release: `scripts/release.ps1 <version>` (see README). The user wants releases after major
  changes without being asked.
- No desktop shortcut (user asked): `src-tauri/windows/hooks.nsh` deletes it after every install.
