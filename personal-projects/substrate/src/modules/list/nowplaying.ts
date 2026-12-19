// Now playing: whatever Windows' media controls report (Spotify, a browser tab, ...).
//   > now_playing                                  [youtube]
//   [logo]  Song title
//           artist name
// The logo is the site playing in a browser (YouTube, Twitch, ...) or the app, drawn in white
// like the rest of the UI (Simple Icons paths).
//   1:23 /3:45   ━━━━━━━━━━━────────────   ./prev ./pause ./next
import type { NowPlaying } from "../../bridge";
import { api } from "../../bridge";
import { cmd, setTerm, term } from "../../ui/term";
import { logoFor } from "../logos";
import { Bar, clock, el, setText } from "../dom";
import type { ModuleDef } from "../types";

const nowplaying: ModuleDef = {
  id: "now_playing",
  name: "now_playing",
  order: 30,
  w: 20,
  h: 8,
  card: true,
  needs: { nowPlaying: true },
  mount(host) {
    host.classList.add("mod-np");
    const app = term("[--]");
    const head = el("div", "row");
    head.append(term("> now_playing"), app);
    const title = el("div", "np-title hi");
    const artist = el("div", "np-artist");
    const text = el("div", "np-text");
    text.append(title, artist);
    const logo = el("div", "np-logo");
    const info = el("div", "np-info");
    info.append(logo, text);

    const pos = el("span", "display");
    const total = term("");
    const time = el("div", "val");
    time.append(pos, total);
    const bar = new Bar();
    const keep = (b: HTMLButtonElement) => {
      b.addEventListener("mousedown", (e) => e.stopPropagation());
      return b;
    };
    const toggle = keep(cmd("./play", () => void api.mediaControl("toggle")));
    const controls = el("div", "chips");
    controls.append(
      keep(cmd("./prev", () => void api.mediaControl("prev"))),
      toggle,
      keep(cmd("./next", () => void api.mediaControl("next"))),
    );
    const foot = el("div", "np-foot");
    foot.append(time, bar.el, controls);
    host.append(head, info, foot);

    let last: NowPlaying | null = null;
    let at = 0;
    const tick = () => {
      const n = last;
      if (!n?.active) return;
      const p = n.position + (n.playing ? (performance.now() - at) / 1000 : 0);
      const cur = n.duration > 0 ? Math.min(p, n.duration) : p;
      setText(pos, clock(cur));
      setTerm(total, n.duration > 0 ? `/${clock(n.duration)}` : "/live");
      bar.set(n.duration > 0 ? cur / n.duration : 0);
    };
    const timer = window.setInterval(tick, 500);

    return {
      nowPlaying(n: NowPlaying) {
        last = n;
        at = performance.now();
        host.classList.toggle("idle", !n.active);
        const source = n.site || n.app;
        const svg = n.active ? logoFor(source) : null;
        if (logo.dataset.src !== (svg ? source : "")) {
          logo.dataset.src = svg ? source : "";
          logo.innerHTML = svg ?? "";
        }
        host.classList.toggle("has-logo", !!svg);
        if (!n.active) {
          setTerm(app, "[--]");
          setText(title, "nothing playing");
          setText(artist, "start music or a video anywhere");
          setText(pos, "-:--");
          setTerm(total, "");
          bar.set(0);
          setTerm(toggle, "./play");
          return;
        }
        setTerm(app, `[${source || "media"}]`);
        setText(title, n.title || "untitled");
        setText(artist, n.artist || "");
        setTerm(toggle, n.playing ? "./pause" : "./play");
        tick();
      },
      dispose: () => clearInterval(timer),
    };
  },
};
export default nowplaying;
