// The widgets library: small, subtle things that live in the frame slots.
// A widget mounts into a slot element and optionally receives system metrics once a second.
import { api, type Metrics } from "../bridge";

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

/** Plain-text metric widget: "LABEL value". */
function textWidget(id: string, name: string, label: string, format: (m: Metrics) => string | null): WidgetDef {
  return {
    id,
    name,
    metrics: true,
    mount(el) {
      el.innerHTML = `<span class="label">${label}</span><span class="value">—</span>`;
      const value = el.querySelector(".value")!;
      return { update: (m) => (value.textContent = format(m) ?? "—") };
    },
  };
}

const pct = (v?: number) => (v === undefined ? null : `${Math.round(v)}%`);
const gb = (used?: number, total?: number) =>
  used === undefined || total === undefined ? null : `${used.toFixed(1)}/${total.toFixed(0)} GB`;
const deg = (v?: number) => (v === undefined ? null : `${Math.round(v)}°C`);

export const WIDGETS: WidgetDef[] = [
  {
    id: "brand",
    name: "Brand",
    metrics: false,
    mount(el) {
      el.textContent = "SUBSTRATE:.";
      el.classList.add("brand");
      return {};
    },
  },
  textWidget("cpu", "CPU usage", "CPU", (m) => pct(m.cpuUsage)),
  textWidget("ram", "RAM usage", "RAM", (m) => gb(m.ramUsedGb, m.ramTotalGb)),
  textWidget("gpu", "GPU usage", "GPU", (m) => pct(m.gpuUsage)),
  textWidget("gpu-temp", "GPU temperature", "GPU", (m) => deg(m.gpuTemp)),
  textWidget("vram", "VRAM", "VRAM", (m) => gb(m.vramUsedGb, m.vramTotalGb)),
  {
    id: "cpu-temp",
    name: "CPU temperature",
    metrics: true,
    mount(el) {
      el.innerHTML = `<span class="label">CPU</span><span class="value">—</span>`;
      const value = el.querySelector(".value") as HTMLElement;
      let status = "";
      return {
        update(m) {
          if (m.cpuTempStatus === "off") {
            if (status !== "off") {
              // One click → one Windows admin prompt → works from then on.
              value.innerHTML = `<button title="One Windows admin prompt, then it just works">enable temp</button>`;
              value.querySelector("button")!.addEventListener("click", (e) => {
                e.stopPropagation();
                value.textContent = "approve the prompt…";
                void api.enableCpuTemp();
              });
            }
          } else {
            value.textContent = m.cpuTempStatus === "starting" ? "…" : (deg(m.cpuTemp) ?? "—");
          }
          status = m.cpuTempStatus;
        },
      };
    },
  },
];

export function findWidget(id: string | undefined) {
  return WIDGETS.find((w) => w.id === id);
}
