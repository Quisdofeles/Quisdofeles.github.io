// SUBSTRATE:. in Thuast on a glass card, with the running version underneath.
import { getVersion } from "@tauri-apps/api/app";
import { el } from "../dom";
import type { ModuleDef } from "../types";
import { setTerm, term } from "../../ui/term";

const wordmark: ModuleDef = {
  id: "wordmark",
  name: "wordmark",
  order: 10,
  w: 12,
  h: 4,
  card: true,
  mount(host) {
    host.classList.add("mod-wordmark");
    const version = term("// v_", "version", "div");
    host.append(el("span", "display", "SUBSTRATE:."), version);
    void getVersion().then((v) => setTerm(version, `// v${v}`)).catch(() => {});
    return {};
  },
};
export default wordmark;

