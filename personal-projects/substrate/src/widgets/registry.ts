// The widgets library: things that live in the frame slots.
// A widget mounts into a slot element and optionally receives system metrics once a second.
import { api, type Metrics } from "../bridge";
import { SLOTS, type SlotId } from "../ui/layout";

export interface WidgetInstance {
  update?(m: Metrics): void;
  dispose?(): void;
}

export interface WidgetDef {
  id: string;
  name: string;
  /** Needs `substrate:metrics` (Rust only samples while some widget needs it). */
  metrics: boolean;
  mount(el: HTMLElement): WidgetInstance;
}

/** Load at or above this share of capacity shows in the signal colour. */
const HOT = 0.85;

const el = (tag: string, cls?: string, text?: string) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};

/** One readout: label, a thin load bar, value, extra. The bar turns signal-colour when hot. */
class Readout {
  readonly root = el("span", "ro");
  private fill = el("span");
  private value = el("span", "v", "—");
  readonly extra = el("span", "x");
  constructor(label: string) {
    const bar = el("span", "bar");
    bar.append(this.fill);
    this.root.append(el("span", "k", label), bar, this.value, this.extra);
  }
  set(share: number | undefined, text: string | undefined) {
    const s = share === undefined ? 0 : Math.max(0, Math.min(1, share));
    this.fill.style.width = `${(s * 100).toFixed(1)}%`;
    this.root.classList.toggle("hot", s >= HOT);
    this.value.textContent = text ?? "—";
  }
}

/** Sizes in GB as short terminal units: "15.7g", "412g", "1.15t". */
const size = (n: number) => (n >= 1000 ? `${(n / 1024).toFixed(2)}t` : n >= 100 ? `${n.toFixed(0)}g` : `${n.toFixed(1)}g`);
/** "used/total": the unit is shown once, unless the two differ (e.g. "412g/1.82t"). */
const usage = (used: number, total: number) => {
  const u = size(used), t = size(total);
  return u.slice(-1) === t.slice(-1) ? `${u.slice(0, -1)}/${t}` : `${u}/${t}`;
};

/** CPU, GPU, memory, video memory and storage on one line. */
const systemData: WidgetDef = {
  id: "system",
  name: "System data",
  metrics: true,
  mount(host) {
    host.classList.add("sys");
    const cpu = new Readout("cpu");
    const gpu = new Readout("gpu");
    const mem = new Readout("mem");
    const vram = new Readout("vram");
    const disks = el("span", "disks");
    const gpuSep = el("span", "sep", "│");
    const vramSep = el("span", "sep", "│");
    host.append(cpu.root, el("span", "sep", "│"), gpu.root, gpuSep, mem.root, el("span", "sep", "│"), vram.root, vramSep, disks);

    let tempState = "";
    let diskKey = "";
    let diskReadouts: Readout[] = [];

    return {
      update(m) {
        const cpuPct = m.cpuUsage;
        cpu.set(cpuPct === undefined ? undefined : cpuPct / 100, cpuPct === undefined ? undefined : `${Math.round(cpuPct)}%`);
        // CPU temperature: one click sets it up (one Windows admin prompt), then it just shows.
        if (m.cpuTempStatus === "off") {
          if (tempState !== "off") {
            cpu.extra.replaceChildren();
            const b = el("button", "act", "enable temp") as HTMLButtonElement;
            b.title = "One Windows admin prompt, then it runs silently";
            b.addEventListener("click", (e) => {
              e.stopPropagation();
              b.textContent = "approve the prompt";
              void api.enableCpuTemp();
            });
            cpu.extra.append(b);
          }
        } else {
          cpu.extra.textContent = m.cpuTemp !== undefined ? `${m.cpuTemp}°` : "…";
        }
        tempState = m.cpuTempStatus;

        // NVIDIA GPU readouts disappear on PCs without one.
        const hasGpu = m.gpuUsage !== undefined;
        gpu.root.hidden = vram.root.hidden = gpuSep.hidden = vramSep.hidden = !hasGpu;
        gpu.set(hasGpu ? m.gpuUsage! / 100 : undefined, hasGpu ? `${m.gpuUsage}%` : undefined);
        gpu.extra.textContent = m.gpuTemp !== undefined ? `${m.gpuTemp}°` : "";
        if (m.vramUsedGb !== undefined && m.vramTotalGb) vram.set(m.vramUsedGb / m.vramTotalGb, usage(m.vramUsedGb, m.vramTotalGb));

        if (m.ramUsedGb !== undefined && m.ramTotalGb) mem.set(m.ramUsedGb / m.ramTotalGb, usage(m.ramUsedGb, m.ramTotalGb));

        // Storage: one readout per internal drive.
        const drives = m.drives ?? [];
        const key = drives.map((d) => d.name).join(",");
        if (key !== diskKey) {
          diskKey = key;
          disks.replaceChildren();
          diskReadouts = drives.map((d) => {
            const r = new Readout(d.name.toLowerCase());
            disks.append(r.root);
            return r;
          });
        }
        drives.forEach((d, i) => diskReadouts[i].set(d.usedGb / d.totalGb, usage(d.usedGb, d.totalGb)));
      },
    };
  },
};

export const WIDGETS: WidgetDef[] = [
  {
    id: "brand",
    name: "Brand",
    metrics: false,
    mount(host) {
      host.classList.add("brand");
      host.append(el("span", "word", "SUBSTRATE:."), el("span", "cursor"));
      return {};
    },
  },
  systemData,
];

export function findWidget(id: string | undefined) {
  return WIDGETS.find((w) => w.id === id);
}

/** Widgets from before System data existed; each now means System data. */
const OLD_DATA_WIDGETS = new Set(["cpu", "ram", "gpu", "gpu-temp", "vram", "cpu-temp"]);

/**
 * Bring a saved slot layout up to date: the old single-number widgets become one System data
 * widget (in the first slot that had one of them). Returns true if anything changed.
 */
export function upgradeWidgets(placed: Partial<Record<SlotId, string>>): boolean {
  let changed = false;
  let haveSystem = Object.values(placed).includes("system");
  for (const slot of SLOTS) {
    const id = placed[slot];
    if (!id || !OLD_DATA_WIDGETS.has(id)) continue;
    changed = true;
    if (haveSystem) delete placed[slot];
    else {
      placed[slot] = "system";
      haveSystem = true;
    }
  }
  return changed;
}
