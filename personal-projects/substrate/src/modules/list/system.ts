// Diagnostics (id "system": saved layouts keep it). One column per reading, side by side, so
// the card stays the one module height: a label, the big value, its unit (and share), an
// ASCII bar. Network (down / up) lives here too (it was its own module until v0.8).
//   // diagnostics                       uptime:3d_04h | free_c:0.71tb | wifi
//   > cpu    > gpu    > ram    > vram   > disk_c  > down   > up
//   6%       5%       16.4     2.0      1.15      41.6     328
//   31°c     48°c     /31.8 52%  ...    /1.86 62%  mbps    kbps
//   [▓░░░]   [▓░░░]   [▓▓▓░]   ...                [▓▓░░]   [▓░░░]
// Network bars show the rate against the busiest it has been lately (they have no "full").
import { api, type Metrics } from "../../bridge";
import { setTerm, term } from "../../ui/term";
import { Bar, duration, el, setText } from "../dom";
import type { ModuleDef } from "../types";

const gb = (n: number) => (n >= 100 ? n.toFixed(0) : n.toFixed(1));
const pct = (share: number) => `${Math.round(share * 100)}%`;
/** Drives report GB (GiB): storage reads in terabytes. */
const tb = (g: number) => (g / 1024).toFixed(2);

/** Bytes per second → [value, unit] in bits (what internet plans are sold in). */
function rate(bps: number): [string, string] {
  const bits = bps * 8;
  if (bits >= 1e9) return [(bits / 1e9).toFixed(2), "gbps"];
  if (bits >= 1e6) return [(bits / 1e6).toFixed(bits >= 1e8 ? 0 : 1), "mbps"];
  return [(bits / 1e3).toFixed(0), "kbps"];
}

/** One reading: label, big value, unit + share, bar. */
class Cell {
  readonly root = el("div", "cell");
  readonly value = el("span", "display", "--");
  readonly unit = term("");
  readonly tail = term("", "tail");
  readonly bar = new Bar();
  constructor(label: string) {
    const meta = el("div", "meta");
    meta.append(this.unit, this.tail);
    this.root.append(term(`> ${label}`, "label"), this.value, meta, this.bar.el);
  }
  /** used of total → value, "/total<unit>", share and bar. */
  fill(used: number | undefined, total: number | undefined, unit: string, fmt = gb) {
    if (used === undefined || !total) {
      setText(this.value, "--");
      setTerm(this.unit, "n/a");
      setTerm(this.tail, "");
      this.bar.set(undefined);
      return;
    }
    setText(this.value, fmt(used));
    setTerm(this.unit, `/${fmt(total)}${unit}`);
    setTerm(this.tail, pct(used / total));
    this.bar.set(used / total);
  }
}

const system: ModuleDef = {
  id: "system",
  name: "diagnostics",
  order: 50,
  w: 34,
  h: 8,
  card: true,
  needs: { metrics: true },
  mount(host) {
    host.classList.add("mod-diag");
    const info = term("");
    const head = el("div", "row");
    head.append(term("// diagnostics"), info);

    const cpu = new Cell("cpu");
    const gpu = new Cell("gpu");
    const ram = new Cell("ram");
    const vram = new Cell("vram");
    const disk = new Cell("disk_c");
    const down = new Cell("down");
    const up = new Cell("up");
    const cells = el("div", "cells");
    cells.append(...[cpu, gpu, ram, vram, disk, down, up].map((c) => c.root));
    host.append(head, cells);

    // Network bars: the rate against the busiest it's been lately (slowly forgets, floor 1 mbps).
    const peak = { down: 125_000, up: 125_000 };
    let tempState = "";
    return {
      metrics(m: Metrics) {
        // cpu: usage, temperature (needs a one-time setup: one Windows admin prompt).
        const c = m.cpuUsage;
        setText(cpu.value, c === undefined ? "--" : `${Math.round(c)}%`);
        cpu.bar.set(c === undefined ? undefined : c / 100);
        if (m.cpuTempStatus === "off") {
          if (tempState !== "off") {
            const b = el("button", "act t", "./enable_temp") as HTMLButtonElement;
            b.title = "One Windows admin prompt, then it runs silently";
            b.addEventListener("mousedown", (e) => e.stopPropagation());
            b.addEventListener("click", (e) => {
              e.stopPropagation();
              b.textContent = "approve_prompt";
              void api.enableCpuTemp();
            });
            cpu.unit.dataset.t = "";
            cpu.unit.replaceChildren(b);
          }
        } else {
          setTerm(cpu.unit, m.cpuTemp !== undefined ? `${m.cpuTemp}°c` : "...");
        }
        tempState = m.cpuTempStatus;

        if (m.gpuUsage !== undefined) {
          setText(gpu.value, `${m.gpuUsage}%`);
          setTerm(gpu.unit, m.gpuTemp !== undefined ? `${m.gpuTemp}°c` : "");
        } else {
          setText(gpu.value, "--");
          setTerm(gpu.unit, "n/a");
        }
        gpu.bar.set(m.gpuUsage === undefined ? undefined : m.gpuUsage / 100);

        ram.fill(m.ramUsedGb, m.ramTotalGb, "gb");
        vram.fill(m.vramUsedGb, m.vramTotalGb, "gb");
        const c$ = m.drives.find((d) => d.name.toUpperCase() === "C:") ?? m.drives[0];
        disk.fill(c$?.usedGb, c$?.totalGb, "tb", tb);

        for (const [cell, key, v] of [[down, "down", m.net?.downBps], [up, "up", m.net?.upBps]] as const) {
          if (v === undefined) {
            setText(cell.value, "--");
            setTerm(cell.unit, "n/a");
            cell.bar.set(undefined);
            continue;
          }
          peak[key] = Math.max(peak[key] * 0.995, v, 125_000);
          const [n, u] = rate(v);
          setText(cell.value, n);
          setTerm(cell.unit, u);
          cell.bar.set(v / peak[key]);
        }

        const parts = [`uptime:${duration(m.uptimeSecs ?? 0)}`];
        if (c$) parts.push(`free_c:${tb(c$.totalGb - c$.usedGb)}tb`);
        if (m.net) parts.push(m.net.kind);
        setTerm(info, parts.join(" | "));
      },
    };
  },
};
export default system;
