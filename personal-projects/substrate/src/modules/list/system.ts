// System monitor: // system.monitor [live], then cpu, gpu, ram, vram in a 2×2 grid.
// Each cell: a tiny label, a big value, a small unit, a thin bar.
import { api, type Metrics } from "../../bridge";
import { setTerm, term } from "../../ui/term";
import { el, setText } from "../dom";
import type { ModuleDef } from "../types";

class Cell {
  readonly root = el("div", "cell");
  private value = el("span", "display", "--");
  readonly unit = term("", "unit");
  private fill = el("span");
  constructor(label: string) {
    const val = el("div", "val");
    val.append(this.value, this.unit);
    const bar = el("div", "bar");
    bar.append(this.fill);
    this.root.append(term(`> ${label}`), val, bar);
  }
  set(share: number | undefined, value: string, unit: string) {
    const s = share === undefined || Number.isNaN(share) ? 0 : Math.max(0, Math.min(1, share));
    this.fill.style.width = `${(s * 100).toFixed(1)}%`;
    setText(this.value, value);
    setTerm(this.unit, unit);
  }
}

const gb = (n: number) => (n >= 100 ? n.toFixed(0) : n.toFixed(1));

const system: ModuleDef = {
  id: "system",
  name: "system_monitor",
  order: 50,
  w: 17,
  h: 11,
  card: true,
  needs: { metrics: true },
  mount(host) {
    host.classList.add("mod-system");
    const head = el("div", "row");
    head.append(term("// system.monitor"), term("[live]"));
    const grid = el("div", "grid");
    const cpu = new Cell("cpu");
    const gpu = new Cell("gpu");
    const ram = new Cell("ram");
    const vram = new Cell("vram");
    grid.append(cpu.root, gpu.root, ram.root, vram.root);
    host.append(head, grid);
    let tempState = "";
    return {
      metrics(m: Metrics) {
        const c = m.cpuUsage;
        // CPU temperature needs a one-time setup (one Windows admin prompt).
        if (m.cpuTempStatus === "off") {
          cpu.set(c === undefined ? undefined : c / 100, c === undefined ? "--" : `${Math.round(c)}%`, "");
          if (tempState !== "off") {
            const b = el("button", "act t", "./enable_temp") as HTMLButtonElement;
            b.title = "One Windows admin prompt, then it runs silently";
            b.addEventListener("click", (e) => {
              e.stopPropagation();
              b.textContent = "approve_prompt";
              void api.enableCpuTemp();
            });
            cpu.unit.dataset.t = "";
            cpu.unit.replaceChildren(b);
          }
        } else {
          cpu.set(c === undefined ? undefined : c / 100, c === undefined ? "--" : `${Math.round(c)}%`, m.cpuTemp !== undefined ? `${m.cpuTemp}°c` : "...");
        }
        tempState = m.cpuTempStatus;

        if (m.gpuUsage !== undefined) gpu.set(m.gpuUsage / 100, `${m.gpuUsage}%`, m.gpuTemp !== undefined ? `${m.gpuTemp}°c` : "");
        else gpu.set(undefined, "--", "n/a");
        if (m.ramUsedGb !== undefined && m.ramTotalGb) ram.set(m.ramUsedGb / m.ramTotalGb, gb(m.ramUsedGb), `/${gb(m.ramTotalGb)}gb`);
        if (m.vramUsedGb !== undefined && m.vramTotalGb) vram.set(m.vramUsedGb / m.vramTotalGb, gb(m.vramUsedGb), `/${gb(m.vramTotalGb)}gb`);
        else vram.set(undefined, "--", "n/a");
      },
    };
  },
};
export default system;
