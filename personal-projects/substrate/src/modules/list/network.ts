// Network: download and upload speed right now, each with the last minute as a graph.
//   > network                                   [ethernet]
//   > down   12.4 mbps   ▁▂▅▃▂▁▁▂▇▃
//   > up     0.8  mbps   ▁▁▁▂▁▁▁▁▁▁
import type { Metrics } from "../../bridge";
import { setTerm, term } from "../../ui/term";
import { el, setText, Spark } from "../dom";
import type { ModuleDef } from "../types";

/** Bytes per second → [value, unit] in bits (what internet plans are sold in). */
function rate(bps: number): [string, string] {
  const bits = bps * 8;
  if (bits >= 1e9) return [(bits / 1e9).toFixed(2), "gbps"];
  if (bits >= 1e6) return [(bits / 1e6).toFixed(bits >= 1e8 ? 0 : 1), "mbps"];
  return [(bits / 1e3).toFixed(0), "kbps"];
}

const network: ModuleDef = {
  id: "network",
  name: "network",
  order: 90,
  w: 14,
  h: 7,
  card: true,
  needs: { metrics: true },
  mount(host) {
    host.classList.add("mod-diag", "mod-net");
    const kind = term("[--]");
    const head = el("div", "row");
    head.append(term("> network"), kind);
    const make = (label: string) => {
      const spark = new Spark(60, undefined, 125_000); // at least 1 mbps tall
      const value = el("span", "display", "--");
      const unit = term("");
      const val = el("div", "val");
      val.append(value, unit);
      const g = el("div", "graph");
      g.append(spark.el);
      const r = el("div", "drow");
      r.append(term(`> ${label}`, "label"), val, g);
      return { r, spark, value, unit };
    };
    const down = make("down");
    const up = make("up");
    const rows = el("div", "rows");
    rows.append(down.r, up.r);
    host.append(head, rows);
    return {
      metrics(m: Metrics) {
        if (!m.net) return;
        setTerm(kind, `[${m.net.kind}]`);
        for (const [row, v] of [[down, m.net.downBps], [up, m.net.upBps]] as const) {
          const [n, u] = rate(v);
          setText(row.value, n);
          setTerm(row.unit, u);
          row.spark.push(v);
        }
      },
    };
  },
};
export default network;
