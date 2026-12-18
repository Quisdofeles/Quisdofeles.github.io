// SUBSTRATE:. in Thuast, no card.
import { el } from "../dom";
import type { ModuleDef } from "../types";

const wordmark: ModuleDef = {
  id: "wordmark",
  name: "wordmark",
  order: 10,
  w: 9,
  h: 2,
  card: false,
  mount(host) {
    host.classList.add("mod-wordmark");
    host.append(el("span", "display", "SUBSTRATE:."));
    return {};
  },
};
export default wordmark;
