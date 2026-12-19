// What Substrate itself costs the machine: the app plus its WebView2 processes (app_usage.rs),
// and this window's drawing.
//   // substrate.usage    live:2/2
//   cpu    [▓░░░░░░░]   2%
//   gpu    [▓░░░░░░░]   9%
//   ram    [▓░░░░░░░] 412m  32g
//   vram   [▓░░░░░░░] 380m  12g
//   fps    [▓▓▓▓▓▓▓▓]  165  1.4ms
// ram/vram bars are the share of the machine's total; fps is against the display's refresh
// (0 = idle: a still image isn't redrawn until something changes). live:N/M = wallpaper windows
// running (the rest are auto-paused, e.g. behind a fullscreen game).
import type { Metrics } from "../../bridge";
import { setTerm, term } from "../../ui/term";
import { Bar, el } from "../dom";
import type { AppReport, ModuleDef } from "../types";

/** Megabytes, short: 412m, 1.2g */
const mb = (v: number) => (v >= 1000 ? `${(v / 1024).toFixed(1)}g` : `${Math.round(v)}m`);
const gb = (v: number) => `${Math.round(v)}g`;

class Row {
  readonly bar = new Bar();
  readonly value = term("--", "v");
  readonly extra = term("", "x");
  constructor(parent: HTMLElement, label: string) {
    parent.append(term(label, "k"), this.bar.el, this.value, this.extra);
  }
  set(share: number | undefined, value: string, extra = "") {
    this.bar.set(share === undefined ? undefined : Math.max(0, Math.min(1, share)));
    setTerm(this.value, value);
    setTerm(this.extra, extra);
  }
}

const appUsage: ModuleDef = {
  id: "app_usage",
  name: "app_usage",
  order: 55,
  w: 10,
  h: 7,
  card: true,
  needs: { metrics: true, app: true },
  mount(host) {
    host.classList.add("mod-diag");
    const state = term("", "info");
    const head = el("div", "row");
    head.append(term("// substrate.usage"), state);
    const rows = el("div", "rows");
    const [cpu, gpu, ram, vram, fps] = ["cpu", "gpu", "ram", "vram", "fps"].map((l) => new Row(rows, l));
    host.append(head, rows);
    let machine: Metrics | null = null;
    return {
      metrics(m) {
        machine = m;
      },
      app(r: AppReport) {
        const u = r.usage;
        if (u) {
          const live = u.walls.filter((w) => !w.paused).length;
          setTerm(state, live === u.walls.length ? `live:${live}/${u.walls.length}` : `paused:${u.walls.length - live}/${u.walls.length}`);
        }
        const pct = (v: number | undefined) => (v === undefined ? "--" : `${v < 10 ? v.toFixed(1) : Math.round(v)}%`);
        cpu.set(u?.cpu === undefined ? undefined : u.cpu / 100, pct(u?.cpu));
        gpu.set(u?.gpu === undefined ? undefined : u.gpu / 100, pct(u?.gpu));
        const ramTotal = machine?.ramTotalGb;
        ram.set(u?.ramMb !== undefined && ramTotal ? u.ramMb / 1024 / ramTotal : undefined, u?.ramMb === undefined ? "--" : mb(u.ramMb), ramTotal ? gb(ramTotal) : "");
        const vramTotal = machine?.vramTotalGb;
        vram.set(u?.vramMb !== undefined && vramTotal ? u.vramMb / 1024 / vramTotal : undefined, u?.vramMb === undefined ? "--" : mb(u.vramMb), vramTotal ? gb(vramTotal) : "");
        const f = Math.round(r.fps);
        fps.set(f / Math.max(1, r.refresh), String(f), f === 0 ? "idle" : `${r.frameMs.toFixed(1)}ms`);
      },
    };
  },
};
export default appUsage;
