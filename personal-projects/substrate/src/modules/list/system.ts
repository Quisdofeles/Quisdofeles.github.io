// Diagnostics (id "system": saved layouts keep it), small: one line per reading.
//   // diagnostics      up:3d_04h
//   cpu    [▓░░░░░░░]   6%  31°
//   gpu    [▓░░░░░░░]   5%  48°
//   ram    [▓▓▓▓░░░░]  52%  32g
//   vram   [▓░░░░░░░]  16%  12g
//   disk_c [▓▓▓▓▓░░░]  62% 1.9t
//   down   [▓▓░░░░░░] 41.6m bps
//   up     [▓░░░░░░░]  328k bps
// The dim last column is a temperature or the total. Network (it was its own module until
// v0.8) is in bits per second; its bars show the rate against the busiest it has been lately.
import { api, type Metrics } from "../../bridge";
import { setTerm, term } from "../../ui/term";
import { Bar, duration, el } from "../dom";
import type { ModuleDef } from "../types";

const pct = (share: number) => `${Math.round(share * 100)}%`;
/** Short size: 32g, 1.9t (drives report GiB). */
const size = (g: number) => (g >= 1000 ? `${(g / 1024).toFixed(1)}t` : `${Math.round(g)}g`);

/** Bytes per second → bits, short: 328k, 41.6m, 1.2g. */
function rate(bps: number): string {
  const bits = bps * 8;
  if (bits >= 1e9) return `${(bits / 1e9).toFixed(1)}g`;
  if (bits >= 1e6) return `${(bits / 1e6).toFixed(bits >= 1e8 ? 0 : 1)}m`;
  return `${(bits / 1e3).toFixed(0)}k`;
}

/** One reading: label, bar, value, dim extra. */
class Row {
  readonly bar = new Bar();
  readonly value = term("--", "v");
  readonly extra = term("", "x");
  constructor(parent: HTMLElement, label: string) {
    parent.append(term(label, "k"), this.bar.el, this.value, this.extra);
  }
  set(share: number | undefined, value: string, extra = "") {
    this.bar.set(share);
    setTerm(this.value, value);
    setTerm(this.extra, extra);
  }
}

const system: ModuleDef = {
  id: "system",
  name: "diagnostics",
  order: 50,
  // Wider than most (user asked, v0.10): room for the bars.
  w: 14,
  h: 7,
  card: true,
  needs: { metrics: true },
  mount(host) {
    host.classList.add("mod-diag");
    const info = el("span", "info");
    const head = el("div", "row");
    head.append(term("// diagnostics"), info);
    const rows = el("div", "rows");
    const [cpu, gpu, ram, vram, disk, down, up] = ["cpu", "gpu", "ram", "vram", "disk_c", "down", "up"].map((l) => new Row(rows, l));
    host.append(head, rows);

    // Network bars: the rate against the busiest it's been lately (slowly forgets, floor 1 mbps).
    const peak = { down: 125_000, up: 125_000 };
    let tempOff = false;
    const uptime = term("");
    // CPU temperature needs a one-time setup (one Windows admin prompt): offered in the header.
    const enable = el("button", "act t", "./enable_temp") as HTMLButtonElement;
    enable.title = "One Windows admin prompt, then it runs silently";
    enable.addEventListener("mousedown", (e) => e.stopPropagation());
    enable.addEventListener("click", (e) => {
      e.stopPropagation();
      enable.textContent = "approve_prompt";
      void api.enableCpuTemp();
    });
    info.append(uptime);
    return {
      metrics(m: Metrics) {
        const off = m.cpuTempStatus === "off";
        if (off !== tempOff) info.replaceChildren(off ? enable : uptime);
        tempOff = off;
        setTerm(uptime, `up:${duration(m.uptimeSecs ?? 0)}`);

        const deg = (t: number | undefined) => (t !== undefined ? `${t}°` : "");
        const c = m.cpuUsage;
        cpu.set(c === undefined ? undefined : c / 100, c === undefined ? "--" : `${Math.round(c)}%`, deg(m.cpuTemp));
        const g = m.gpuUsage;
        gpu.set(g === undefined ? undefined : g / 100, g === undefined ? "--" : `${g}%`, deg(m.gpuTemp));

        const fill = (row: Row, used: number | undefined, total: number | undefined) =>
          used === undefined || !total ? row.set(undefined, "--") : row.set(used / total, pct(used / total), size(total));
        fill(ram, m.ramUsedGb, m.ramTotalGb);
        fill(vram, m.vramUsedGb, m.vramTotalGb);
        const drive = m.drives.find((d) => d.name.toUpperCase() === "C:") ?? m.drives[0];
        fill(disk, drive?.usedGb, drive?.totalGb);

        for (const [row, key, v] of [[down, "down", m.net?.downBps], [up, "up", m.net?.upBps]] as const) {
          if (v === undefined) {
            row.set(undefined, "--");
            continue;
          }
          peak[key] = Math.max(peak[key] * 0.995, v, 125_000);
          row.set(v / peak[key], rate(v), "bps");
        }
      },
    };
  },
};
export default system;
