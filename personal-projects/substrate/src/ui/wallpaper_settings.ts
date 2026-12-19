// One wallpaper's settings: a glass panel under the carousel's centre card (./settings).
//
//   // effect    [none] ascii_fine led_matrix ...
//   // entrance  [quick_fade] ascii_ramp glitch_slice ...
//   // exit      [quick_fade] ...
//   // connect   [sequence] overlap   <- 50% ->
//   // fit       [fill] fit stretch
//
// Every row is click-only. Changes save at once (and show at once when this is the wallpaper
// on screen). Editing a preset (./effects, ./transitions) changes every wallpaper using it.
import type { FitMode, WallpaperSettings } from "../bridge";
import { cmd, term } from "./term";

export interface SettingsHost {
  effects(): { id: string; name: string }[];
  transitions(): { id: string; name: string }[];
  get(media: string): WallpaperSettings;
  set(media: string, patch: Partial<WallpaperSettings>): void;
  fit(media: string): FitMode;
  setFit(media: string, fit: FitMode): void;
}

const FITS: FitMode[] = ["fill", "fit", "stretch"];
const OVERLAP_STEP = 0.1;

export class WallpaperSettingsPanel {
  readonly el = document.createElement("div");
  private body = document.createElement("div");
  private media: string | null = null;

  constructor(private host: SettingsHost, onClose: () => void) {
    this.el.className = "ws-panel glass";
    for (const t of ["mousedown", "click", "wheel"] as const) this.el.addEventListener(t, (e) => e.stopPropagation());
    const head = document.createElement("div");
    head.className = "ws-head";
    head.append(term("[wallpaper]", "hi"), cmd("./close", () => onClose()));
    this.body.className = "ws-body";
    this.el.append(head, this.body);
  }

  /** Show the settings of this media (null: nothing to set, e.g. the add card). */
  show(media: string | null) {
    this.media = media;
    this.render();
  }

  private render() {
    this.body.innerHTML = "";
    const id = this.media;
    if (!id) return;
    const s = this.host.get(id);
    const ids = (list: { id: string; name: string }[]) => list.filter((p) => p.id);
    this.row("// effect", [{ id: "", name: "none" }, ...ids(this.host.effects())], s.effect ?? "", (v) => this.host.set(id, { effect: v }));
    const ts = [{ id: "", name: "quick_fade" }, ...ids(this.host.transitions())];
    this.row("// entrance", ts, s.entrance ?? "", (v) => this.host.set(id, { entrance: v }));
    this.row("// exit", ts, s.exit ?? "", (v) => this.host.set(id, { exit: v }));
    const connect = s.connect ?? "sequence";
    const conn = this.row(
      "// connect",
      [
        { id: "sequence", name: "sequence" },
        { id: "overlap", name: "overlap" },
      ],
      connect,
      (v) => this.host.set(id, { connect: v as WallpaperSettings["connect"] }),
    );
    if (connect === "overlap") {
      // How much of the exit the next entrance overlaps, in 10% steps (click-only).
      const amount = Math.round((s.overlap ?? 0.5) * 100);
      const val = term(`${amount}%`, "ws-val");
      const step = (d: number) => {
        const next = Math.max(OVERLAP_STEP, Math.min(1, Math.round(((s.overlap ?? 0.5) + d) * 10) / 10));
        this.host.set(id, { overlap: next });
        this.render();
      };
      conn.append(cmd("<-", () => step(-OVERLAP_STEP)), val, cmd("->", () => step(OVERLAP_STEP)));
    }
    this.row(
      "// fit",
      FITS.map((f) => ({ id: f, name: f })),
      this.host.fit(id),
      (v) => this.host.setFit(id, v as FitMode),
    );
  }

  /** A label and a chip per choice; the chosen one reads [name]. */
  private row(label: string, choices: { id: string; name: string }[], value: string, pick: (id: string) => void): HTMLElement {
    const r = document.createElement("div");
    r.className = "ws-row";
    r.append(term(label, "ws-label"));
    const chips = document.createElement("div");
    chips.className = "ws-chips";
    const known = choices.some((c) => c.id === value) ? value : "";
    for (const c of choices) {
      const on = c.id === known;
      const b = cmd(on ? `[${c.name}]` : c.name, () => {
        if (on) return;
        pick(c.id);
        this.render();
      }, on ? "on" : "");
      chips.append(b);
    }
    r.append(chips);
    this.body.append(r);
    return chips;
  }
}

