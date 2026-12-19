// SUBSTRATE:. in Thuast on a glass card, big (the card is the one module height), under a
// header like every other module's:
//   // live_wallpaper                       [v0.8.0]
//   SUBSTRATE:.
//   > side_button: media                     [click_only]
import { getVersion } from "@tauri-apps/api/app";
import { el } from "../dom";
import type { ModuleDef } from "../types";
import { setTerm, term } from "../../ui/term";

const wordmark: ModuleDef = {
  id: "wordmark",
  name: "wordmark",
  order: 10,
  w: 23,
  h: 8,
  card: true,
  mount(host) {
    host.classList.add("mod-wordmark");
    const version = term("[v_]");
    const head = el("div", "row");
    head.append(term("// live_wallpaper"), version);
    const foot = el("div", "row foot");
    foot.append(term("> side_button: media"), term("[click_only]"));
    host.append(head, el("span", "display", "SUBSTRATE:."), foot);
    void getVersion().then((v) => setTerm(version, `[v${v}]`)).catch(() => {});
    return {};
  },
};
export default wordmark;

