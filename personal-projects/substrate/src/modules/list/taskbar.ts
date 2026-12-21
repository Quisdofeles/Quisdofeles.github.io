// Taskbar (v0.17, user asked): the apps on the real Windows taskbar, in its order, on the
// wallpaper, plus Start, Search, the hidden icons and quick settings. Windows' taskbar stays;
// this mirrors it (Rust reads it: taskbar.rs).
// Long and skinny (user asked): every app in one row, the text and commands on a line below:
//   [1][2][3] ... [30]
//   ./start ./search                 <- ->  [5_open]  ./tray ^  net:booknet vol:84% mic:discord
// The card is as wide as its apps (user asked; or the text line, if that's longer): it asks the
// grid for that width (`module-width` event, host.ts → fitWidth). The name slot shows the app
// under the pointer (`> google_chrome [2]`). If the apps can't fit the screen they scroll
// sideways (wheel, <- ->, faded edges).
// Icons are drawn in grey like the rest of the UI. A click does what the taskbar button does:
// launch, bring up, minimize when it's in front, next window when it has several.
import type { TaskApp, Taskbar } from "../../bridge";
import { api } from "../../bridge";
import { cmd, setTerm, term } from "../../ui/term";
import { el } from "../dom";
import type { ModuleDef } from "../types";

/** "Google Chrome" → "google_chrome". */
const snake = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "app";
const short = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + "~" : s);

/** Icons by app id (an object URL of a grey PNG), shared by every taskbar module on this
 *  window, fetched once. Made grey here, once: a CSS filter (or a canvas) per icon made each
 *  one its own GPU layer, redrawn every frame over a moving wallpaper (+2.6% GPU). */
const icons = new Map<string, Promise<string | null>>();
function iconFor(app: TaskApp, size: number): Promise<string | null> {
  let p = icons.get(app.id);
  if (!p) {
    p = api
      .taskbarIcon(app.id, app.name, size)
      .then(async (buf) => {
        const v = new DataView(buf);
        const w = v.getUint32(0, true);
        const h = v.getUint32(4, true);
        const px = new Uint8ClampedArray(buf, 8, w * h * 4);
        for (let i = 0; i < px.length; i += 4) {
          // Grey by luminance, a touch of contrast (the UI is grayscale).
          const y = 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2];
          px[i] = px[i + 1] = px[i + 2] = Math.min(255, Math.max(0, (y - 128) * 1.1 + 128));
        }
        const c = new OffscreenCanvas(w, h);
        c.getContext("2d")!.putImageData(new ImageData(px, w, h), 0, 0);
        return URL.createObjectURL(await c.convertToBlob({ type: "image/png" }));
      })
      .catch(() => null);
    icons.set(app.id, p);
  }
  return p;
}

/** Stops the press reaching the wallpaper (module drag, scene) while it's on a control. */
function keep<T extends HTMLElement>(b: T): T {
  b.addEventListener("mousedown", (e) => e.stopPropagation());
  return b;
}

const taskbar: ModuleDef = {
  id: "taskbar",
  name: "taskbar",
  order: 35,
  // The one module that isn't MODULE_ROWS tall (user asked: long and skinny). The width is
  // only the default until the apps are known: the card fits them.
  w: 48,
  h: 4,
  card: true,
  needs: { taskbar: true },
  mount(host) {
    host.classList.add("mod-tb");
    const label = term("[0_open]", "tb-name");
    const left = keep(cmd("<-", () => strip.scrollBy({ left: -strip.clientWidth * 0.8, behavior: "smooth" })));
    const right = keep(cmd("->", () => strip.scrollBy({ left: strip.clientWidth * 0.8, behavior: "smooth" })));
    const nav = el("div", "chips tb-nav");
    nav.append(left, right);

    const strip = el("div", "tb-strip");
    strip.addEventListener("wheel", (e) => {
      e.stopPropagation();
      strip.scrollBy({ left: (e.deltaY || e.deltaX) > 0 ? 160 : -160, behavior: "smooth" });
    });

    const start = keep(cmd("./start", () => void api.taskbarOpen("start")));
    const search = keep(cmd("./search", () => void api.taskbarOpen("search")));
    const tray = keep(cmd("./tray ^", () => void api.taskbarOpen("tray")));
    const net = keep(cmd("net:--", () => void api.taskbarOpen("quick")));
    const vol = keep(cmd("vol:--", () => void api.taskbarOpen("quick")));
    const mic = keep(cmd("mic:off", () => void api.taskbarOpen("mic")));
    const cmds = el("div", "chips");
    cmds.append(start, search);
    const status = el("div", "chips tb-status");
    status.append(tray, net, vol, mic);
    const tail = el("div", "chips tb-right");
    tail.append(nav, label, status);
    const foot = el("div", "tb-foot");
    foot.append(cmds, tail);
    host.append(strip, foot);
    let openText = "[0_open]";
    let nameW = 0;
    let asked = 0;
    /** Ask the grid for a card as wide as the apps (or the text line, if longer). */
    const fitWidth = () => {
      const n = strip.children.length;
      if (!n || !host.isConnected) return;
      const em = parseFloat(getComputedStyle(host).fontSize) || 12;
      const hovered = [...strip.children].some((c) => c.classList.contains("hov"));
      if (!hovered) nameW = label.offsetWidth;
      const apps = n * 2.5 * em + (n - 1) * 0.3 * em;
      const foot = cmds.offsetWidth + 1.1 * em + nameW + 0.9 * em + status.offsetWidth;
      const px = Math.ceil(Math.max(apps, foot) + 2 * 1.25 * em + 2);
      if (Math.abs(px - asked) < 1) return;
      asked = px;
      host.dispatchEvent(new CustomEvent("module-width", { detail: px }));
    };
    void document.fonts.ready.then(fitWidth);

    const tiles = new Map<string, { b: HTMLButtonElement; app: TaskApp }>();
    const px = () => Math.round(Math.min(96, Math.max(32, 22 * devicePixelRatio * 1.5)));

    const tile = (app: TaskApp) => {
      const b = keep(document.createElement("button"));
      b.className = "tb-app act";
      const img = document.createElement("img");
      img.className = "tb-icon";
      img.alt = "";
      img.draggable = false;
      const mark = el("span", "tb-mark");
      const alt = term(`[${snake(app.name).slice(0, 2)}]`, "tb-alt");
      b.append(img, alt, mark);
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        const t = tiles.get(app.id);
        if (t) void api.taskbarClick(t.app.id, t.app.name);
      });
      void iconFor(app, px()).then((url) => {
        if (!url) return;
        img.src = url;
        b.classList.add("has-icon");
      });
      return { b, app };
    };

    // The head names the app under the pointer (hover is the .hov class, see ui/pointer.ts).
    const showHover = () => {
      const t = [...tiles.values()].find((t) => t.b.classList.contains("hov"));
      const a = t?.app;
      setTerm(label, a ? `> ${short(snake(a.name), 14)}${a.running ? ` [${a.running}]` : ""}` : openText);
    };
    const hoverWatch = new MutationObserver(showHover);
    hoverWatch.observe(strip, { subtree: true, attributes: true, attributeFilter: ["class"] });

    const nav_ = () => {
      const max = strip.scrollWidth - strip.clientWidth;
      const over = max > 2;
      nav.classList.toggle("over", over);
      left.disabled = !(over && strip.scrollLeft > 2);
      right.disabled = !(over && strip.scrollLeft < max - 2);
      strip.classList.toggle("more-left", over && strip.scrollLeft > 2);
      strip.classList.toggle("more-right", over && strip.scrollLeft < max - 2);
    };
    strip.addEventListener("scroll", nav_, { passive: true });
    const resize = new ResizeObserver(nav_);
    resize.observe(strip);

    return {
      taskbar(t: Taskbar) {
        host.classList.toggle("idle", !t.ok);
        const seen = new Set<string>();
        t.apps.forEach((app, i) => {
          seen.add(app.id);
          let entry = tiles.get(app.id);
          if (!entry) {
            entry = tile(app);
            tiles.set(app.id, entry);
          }
          entry.app = app;
          entry.b.classList.toggle("running", app.running > 0);
          entry.b.classList.toggle("active", app.active);
          // Keep the taskbar's order.
          if (strip.children[i] !== entry.b) strip.insertBefore(entry.b, strip.children[i] ?? null);
        });
        for (const [id, e] of tiles) {
          if (!seen.has(id)) {
            e.b.remove();
            tiles.delete(id);
          }
        }
        const running = t.apps.filter((a) => a.running > 0).length;
        openText = `[${running}_open]`;
        setTerm(net, `net:${t.net ? short(snake(t.net), 14) : "--"}`);
        setTerm(vol, `vol:${t.volume || "--"}`);
        setTerm(mic, `mic:${t.mic ? short(snake(t.mic), 10) : "off"}`);
        mic.classList.toggle("on", !!t.mic);
        showHover();
        nav_();
        fitWidth();
      },
      dispose() {
        hoverWatch.disconnect();
        resize.disconnect();
      },
    };
  },
};
export default taskbar;
