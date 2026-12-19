// SUBSTRATE:. in Thuast on a glass card, under a header like every other module's:
//   // live_wallpaper   [v0.9.0]
//   SUBSTRATE:.
// Always one line (user asked).
import { getVersion } from "@tauri-apps/api/app";
import { el } from "../dom";
import type { ModuleDef } from "../types";
import { setTerm, term } from "../../ui/term";

const wordmark: ModuleDef = {
  id: "wordmark",
  name: "wordmark",
  order: 10,
  w: 12,
  h: 7,
  card: true,
  mount(host) {
    host.classList.add("mod-wordmark");
    const version = term("[v_]");
    const head = el("div", "row");
    head.append(term("// live_wallpaper"), version);
    host.append(head, el("span", "display", "SUBSTRATE:."));
    void getVersion().then((v) => setTerm(version, `[v${v}]`)).catch(() => {});
    return {};
  },
};
export default wordmark;

