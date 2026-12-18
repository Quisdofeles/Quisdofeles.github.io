// Diagnostics (id "system": saved layouts keep it). One row per resource, like a terminal
// monitor: a label, a big value, a small unit, then an ASCII bar.
//   // diagnostics                                   [live]
//   > cpu     6%   31°c     [█▒░░░░░░░░░░░░░]
//   > gpu     5%   48°c     [▓░░░░░░░░░░░░░░]
//   > ram     16.4 /31.8gb  [████████▒░░░░░░] 52%
//   > vram    2.0  /11.9gb  [██▓░░░░░░░░░░░░] 17%
//   > disk_c  1.15 /1.86tb  [█████████▓░░░░░] 62%
//   uptime:3d_04h_12m                    free_c:0.71tb
import { api, type Metrics } from "../../bridge";
import { setTerm, term } from "../../ui/term";
import { Bar, duration, el, setText } from "../dom";
import type { ModuleDef } from "../types";

const gb = (n: number) => (n >= 100 ? n.toFixed(0) : n.toFixed(1));
const pct = (share: number) => `${Math.round(share * 100)}%`;
/** Drives report GB (GiB): storage reads in terabytes. */
const tb = (g: number) => (g / 1024).toFixed(2);

class Row {
  readonly root = el("div", "drow");
  readonly value = el("span", "display", "--");
  readonly unit = term("");
  readonly tail = term("", "tail");
  constructor(label: string, readonly graph: HTMLElement) {
    const val = el("div", "val");
    val.append(this.value, this.unit);
    const g = el("div", "graph");
    g.append(graph);
    this.root.append(term(`> ${label}`, "label"), val, g, this.tail);
  }
}

const system: ModuleDef = {
  id: "system",
  name: "diagnostics",
  order: 50,
  w: 18,
  h: 12,
  card: true,
  needs: { metrics: true },
  mount(host) {
    host.classList.add("mod-diag");
    const head = el("div", "row");
    head.append(term("// diagnostics"), term("[live]"));

    const cpuBar = new Bar();
    const gpuBar = new Bar();
    const ramBar = new Bar();
    const vramBar = new Bar();
    const diskBar = new Bar();
    const cpu = new Row("cpu", cpuBar.el);
    const gpu = new Row("gpu", gpuBar.el);
    const ram = new Row("ram", ramBar.el);
    const vram = new Row("vram", vramBar.el);
    const disk = new Row("disk_c", diskBar.el);
    const rows = el("div", "rows");
    rows.append(cpu.root, gpu.root, ram.root, vram.root, disk.root);

    const uptime = term("uptime:--");
    const free = term("");
    const foot = el("div", "row foot");
    foot.append(uptime, free);
    host.append(head, rows, foot);

    let tempState = "";
    return {
      metrics(m: Metrics) {
        // cpu: usage, temperature (needs a one-time setup: one Windows admin prompt).
        const c = m.cpuUsage;
        setText(cpu.value, c === undefined ? "--" : `${Math.round(c)}%`);
        cpuBar.set(c === undefined ? undefined : c / 100);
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
        gpuBar.set(m.gpuUsage === undefined ? undefined : m.gpuUsage / 100);

        const fill = (row: Row, bar: Bar, used: number | undefined, total: number | undefined, unit: string, fmt = gb) => {
          if (used === undefined || !total) {
            setText(row.value, "--");
            setTerm(row.unit, "n/a");
            setTerm(row.tail, "");
            bar.set(undefined);
            return;
          }
          setText(row.value, fmt(used));
          setTerm(row.unit, `/${fmt(total)}${unit}`);
          setTerm(row.tail, pct(used / total));
          bar.set(used / total);
        };
        fill(ram, ramBar, m.ramUsedGb, m.ramTotalGb, "gb");
        fill(vram, vramBar, m.vramUsedGb, m.vramTotalGb, "gb");
        const c$ = m.drives.find((d) => d.name.toUpperCase() === "C:") ?? m.drives[0];
        fill(disk, diskBar, c$?.usedGb, c$?.totalGb, "tb", tb);

        setTerm(uptime, `uptime:${duration(m.uptimeSecs ?? 0)}`);
        setTerm(free, c$ ? `free_c:${tb(c$.totalGb - c$.usedGb)}tb` : "");
      },
    };
  },
};
export default system;
