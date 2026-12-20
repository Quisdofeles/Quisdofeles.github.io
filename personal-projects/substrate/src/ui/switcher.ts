// The media switcher: a 3D coverflow carousel of smoky glass cards, floating over the viewport.
// The media keeps playing full size underneath; the backdrop blur exists only while open.
//
// Scroll or click a side card to spin; the ring is endless both ways (v0.11.1, user asked): the
// last card leads back to the first, each card shown once, at its nearest place round the ring.
// The centred card IS the choice (user asked): leaving the carousel any way (click off, side
// button, Esc, or clicking the centre card) makes it the wallpaper. The + add_media card
// changes nothing.
// A folder is a presentation: its card shows a few of its items stacked; clicking it (centred)
// starts the presentation, ./open browses its items (<- back returns). Picking an item inside
// starts the presentation from that item.
//
// Building presentations here: ./add_to under a wallpaper puts it in a presentation (or a new
// one); inside a folder, + add_media picks files straight into it and ./remove takes one out;
// a folder card has ./rename (typing: the window comes in front) and ./delete.
// Under the centre card: ./settings opens that wallpaper's settings (effect, entrance, exit,
// connect, fit: ui/wallpaper_settings.ts) in a panel below; ./delete (asks once:
// > confirm_delete) removes the file to the Recycle Bin.
import { api, fileUrl, mediaUrl, type MediaItem } from "../bridge";
import { makeThumb, subtitle } from "../media/library";
import { builtinThumb } from "../render/scenes/builtin";

/** A thumbnail on disk, or one drawn in the page (built-in scenes: a blob: url). */
const thumbSrc = (t: string) => (/^(blob|data):/.test(t) ? t : fileUrl(t));
import type { Rect } from "../modules/layout";
import { cmd, setTerm, term, termHtml } from "./term";
import { DEFAULT_CYCLE, WallpaperSettingsPanel, cycleLabel, type SettingsHost } from "./wallpaper_settings";

/** Below the centre card: the caption (3 lines), then the actions, then a panel (settings, add_to). */
const ACTIONS_Y = 84;
const PANEL_Y = 126;

export interface SwitcherHost {
  /** Area to cover (CSS px, relative to the overlay root). */
  area: Rect;
  currentId: string | null | undefined;
  apply(item: MediaItem): void;
  /** Start a presentation (a folder card). */
  applyFolder(folder: string): void;
  /** The presentation running, if any. */
  presentation: string | null | undefined;
  /** Typing a folder name: bring the window in front (true) or send it back. */
  typing(on: boolean): void;
  /** A presentation folder went to the Recycle Bin. */
  folderDeleted(folder: string): void;
  /** A media file was deleted (to the Recycle Bin). */
  deleted(id: string): void;
  onClose(): void;
  settings: SettingsHost;
  /** The settings panel opened or closed (the control card steps aside for it). */
  settingsShown(open: boolean): void;
}

const ADD = "__add__";

export class Switcher {
  private el = document.createElement("div");
  private rail = document.createElement("div");
  private caption = document.createElement("div");
  private actions = document.createElement("div");
  private confirming = false;
  private cards: HTMLElement[] = [];
  private items: MediaItem[] = [];
  /** Everything listed (top level, folders, and what's in them). */
  private all: MediaItem[] = [];
  /** The folder being browsed (./open), or null for the top level. */
  private browsing: string | null = null;
  private index = 0;
  private lastWheel = 0;
  private preview: HTMLVideoElement | null = null;
  private closed = false;
  private settings: WallpaperSettingsPanel | null = null;
  /** The ./add_to panel and the item it's for. */
  private addTo: { el: HTMLElement; id: string; added: Set<string> } | null = null;
  private renaming = false;
  /** Each card's last place round the ring (a jump of more than one = it wrapped round). */
  private places: number[] = [];
  /** Last spin direction: a card exactly opposite the centre comes in from that side. */
  private dir = 1;
  /** The choice was already applied (a centre-card click), so closing doesn't apply it again. */
  private applied = false;
  private onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape" && !this.renaming) this.close();
  };

  constructor(private root: HTMLElement, private host: SwitcherHost) {}

  async open() {
    const { el } = this;
    el.className = "switcher";
    Object.assign(el.style, {
      left: `${this.host.area.x}px`,
      top: `${this.host.area.y}px`,
      width: `${this.host.area.width}px`,
      height: `${this.host.area.height}px`,
      right: "auto",
      bottom: "auto",
    });
    el.innerHTML = `<div class="backdrop"></div>`;
    this.rail.className = "rail";
    this.caption.className = "caption";
    this.actions.className = "actions";
    el.append(this.rail, this.caption, this.actions);
    this.root.append(el);

    el.querySelector(".backdrop")!.addEventListener("click", () => this.close());
    el.addEventListener("wheel", (e) => this.onWheel(e), { passive: true });
    window.addEventListener("keydown", this.onKey);

    await this.load(this.host.currentId ?? null);
  }

  private async load(selectId: string | null) {
    this.all = await api.listMedia();
    this.items = this.all.filter((m) => (m.folder ?? null) === this.browsing);
    let i = this.items.findIndex((m) => m.id === selectId);
    // At the top level, an item inside a folder selects its folder's card.
    if (i < 0 && selectId?.includes("/")) i = this.items.findIndex((m) => m.id === `${selectId.split("/")[0]}/`);
    this.index = i >= 0 ? i : 0;
    this.build();
    void this.fillThumbs();
  }

  private sizes() {
    const w = Math.min(this.host.area.width * 0.34, 720);
    return { w, h: w * 0.5625, spacing: w * 0.36 };
  }

  private build() {
    this.rail.innerHTML = "";
    this.cards = [];
    this.places = [];
    const { w, h } = this.sizes();
    // New media is added at the top level only.
    const all: (MediaItem | typeof ADD)[] = [...this.items, ADD];
    all.forEach((item, i) => {
      const card = document.createElement("div");
      card.className = "card" + (item === ADD ? " add" : "");
      Object.assign(card.style, { width: `${w}px`, height: `${h}px`, marginLeft: `${-w / 2}px`, marginTop: `${-h / 2 - 30}px` });
      if (item === ADD) {
        card.innerHTML = `<div class="placeholder"><span class="t">${termHtml("+ add_media")}</span></div>`;
      } else {
        this.fillCard(card, item);
      }
      card.addEventListener("click", (e) => {
        e.stopPropagation();
        if (i !== this.index) {
          this.dir = this.place(i) > 0 ? 1 : -1;
          this.index = i;
          this.layout();
        } else if (item === ADD) {
          void this.add();
        } else this.close(); // closing applies the centred card
      });
      this.rail.append(card);
      this.cards.push(card);
    });
    this.caption.style.top = `calc(50% + ${h / 2 - 6}px)`;
    this.actions.style.top = `calc(50% + ${h / 2 + ACTIONS_Y}px)`;
    if (this.settings) this.settings.el.style.top = `calc(50% + ${h / 2 + PANEL_Y}px)`;
    this.layout();
  }

  /** The items of a folder, in the order the presentation plays them. */
  private inside(folder: string) {
    return this.all.filter((m) => m.folder === folder);
  }

  private fillCard(card: HTMLElement, item: MediaItem) {
    if (item.kind === "folder") {
      // A few of its items, stacked like a deck.
      const thumbs = this.inside(item.name).filter((m) => m.thumb).slice(0, 3);
      card.classList.add("folder");
      card.innerHTML = thumbs.length
        ? thumbs.map((m, i) => `<img class="stack s${i}" src="${thumbSrc(m.thumb!)}" alt="">`).reverse().join("")
        : `<div class="placeholder"><span class="t">${termHtml("// empty_folder")}</span></div>`;
      card.insertAdjacentHTML("beforeend", `<div class="folder-tag t">${termHtml(`// presentation [${item.size}]`)}</div>`);
      return;
    }
    if (item.thumb) {
      card.innerHTML = `<img src="${thumbSrc(item.thumb)}" alt="">`;
    } else {
      card.innerHTML = `<div class="placeholder"><span class="t">${termHtml(`// ${item.kind}`)}</span></div>`;
    }
  }

  private async fillThumbs() {
    for (const [i, item] of this.items.entries()) {
      if (this.closed) return;
      if (item.kind === "folder") {
        // Its first few items need thumbnails for the stack.
        let made = false;
        for (const m of this.inside(item.name).slice(0, 3)) {
          if (m.thumb || m.kind === "scene") continue;
          m.thumb = await makeThumb(m);
          made ||= !!m.thumb;
          if (this.closed) return;
        }
        if (made) this.fillCard(this.cards[i], item);
        continue;
      }
      if (item.thumb || (item.kind === "scene" && !item.builtin)) continue;
      const thumb = item.builtin ? await builtinThumb(item.id) : await makeThumb(item);
      if (thumb) {
        item.thumb = thumb;
        if (i !== this.index || item.kind !== "video") this.fillCard(this.cards[i], item);
        if (i === this.index) this.updateCaption();
      }
    }
  }

  /** Position every card: centre big and flat, sides tilted away and shrinking. */
  /** A card's place round the ring relative to the centre: -n/2 .. n/2, nearest way round. */
  private place(i: number) {
    const n = this.cards.length;
    let o = (((i - this.index) % n) + n) % n;
    if (o > n / 2 || (o === n / 2 && this.dir < 0)) o -= n;
    return o;
  }

  private layout() {
    const { spacing, w } = this.sizes();
    this.cards.forEach((card, i) => {
      const o = this.place(i);
      // Wrapped round the back of the ring: jump there instead of sliding across the screen.
      const before = this.places[i];
      const jump = before !== undefined && Math.abs(o - before) > 1;
      this.places[i] = o;
      if (jump) {
        card.style.transition = "none";
        requestAnimationFrame(() => requestAnimationFrame(() => (card.style.transition = "")));
      }
      const a = Math.abs(o);
      const s = Math.sign(o);
      const x = o === 0 ? 0 : s * (w * 0.6 + (a - 1) * spacing);
      const scale = o === 0 ? 1 : Math.max(0.5, 0.82 - (a - 1) * 0.08);
      card.style.transform = `translateX(${x}px) translateZ(${-a * 120}px) rotateY(${-s * 52}deg) scale(${scale})`;
      card.style.zIndex = String(100 - a);
      card.style.opacity = a > 5 ? "0" : "1";
      // Dim (not fade) side cards, so cards behind never show through.
      card.style.filter = a === 0 ? "" : `brightness(${Math.max(0.35, 0.8 - (a - 1) * 0.15)})`;
      card.style.pointerEvents = a > 5 ? "none" : "auto";
      card.classList.toggle("center", o === 0);
    });
    this.confirming = false;
    this.updatePreview();
    this.updateCaption();
  }

  /** Centre video card plays a silent looping preview; others show stills. */
  private updatePreview() {
    if (this.preview) {
      const prevCard = this.preview.parentElement;
      this.preview.pause();
      this.preview.remove();
      this.preview = null;
      const idx = this.cards.indexOf(prevCard as HTMLElement);
      if (idx >= 0 && this.items[idx]) this.fillCard(this.cards[idx], this.items[idx]);
    }
    const item = this.items[this.index];
    if (item?.kind === "video") {
      const v = document.createElement("video");
      v.muted = true;
      v.loop = true;
      v.autoplay = true;
      v.playsInline = true;
      v.src = mediaUrl(item);
      if (item.thumb) v.poster = fileUrl(item.thumb);
      this.cards[this.index].innerHTML = "";
      this.cards[this.index].append(v);
      this.preview = v;
    }
  }

  private updateCaption() {
    const item = this.items[this.index];
    if (this.addTo && this.addTo.id !== item?.id) this.closeAddTo();
    if (this.renaming) this.endRename();
    this.settings?.show(item ?? null);
    this.settings?.el.classList.toggle("gone", !item);
    this.fitLift();
    if (!item) {
      const where = this.browsing ? ` to ${this.browsing}/` : "";
      this.caption.innerHTML = `<div class="name t">${termHtml(`> add_media${where}`)}</div><div class="sub t">${termHtml("images | videos | shaders | 3d_scenes")}</div>`;
      this.actions.style.display = "none";
      return;
    }
    this.caption.innerHTML = `<div class="name t"></div><div class="sub t"></div><div class="picks t"></div>`;
    const folder = item.kind === "folder";
    const running = folder && this.host.presentation === item.name ? " | [running]" : "";
    setTerm(this.caption.querySelector<HTMLElement>(".name")!, `> ${this.browsing ? `${this.browsing}/` : ""}${item.name}${folder ? "/" : ""}`);
    setTerm(this.caption.querySelector<HTMLElement>(".sub")!, subtitle(item) + running);
    this.updatePicks();
    this.renderActions(item);
  }

  /** The caption's third line: what this wallpaper (or presentation) is set to, at a glance. */
  updatePicks() {
    const item = this.items[this.index];
    const line = this.caption.querySelector<HTMLElement>(".picks");
    if (!item || !line) return;
    const s = this.host.settings;
    const name = (list: { id: string; name: string }[], id: string | undefined, none: string) => list.find((x) => x.id === id)?.name ?? none;
    if (item.kind === "folder") {
      const p = s.presentation(item.name);
      setTerm(line, `transition:${name(s.transitions(), p.transition, "own")} | cycle:${cycleLabel(p.interval ?? DEFAULT_CYCLE)} | ${p.order ?? "in_order"}`);
    } else {
      const w = s.get(item.id);
      const t = s.transitions();
      setTerm(line, `fx:${name(s.effects(), w.effect, "none")} | in:${name(t, w.entrance, "quick_fade")} | out:${name(t, w.exit, "quick_fade")}`);
    }
  }

  private renderActions(item: MediaItem) {
    this.actions.style.display = "flex";
    this.actions.innerHTML = "";
    const button = (text: string, on: boolean, click: () => void) => {
      const b = document.createElement("button");
      b.className = "cmd t" + (on ? " on" : "");
      setTerm(b, text);
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        click();
      });
      this.actions.append(b);
    };
    const folder = item.kind === "folder";
    if (this.confirming) {
      // Asks once: delete a file or folder (Recycle Bin), or take an item out of a presentation.
      const what = folder ? "> confirm_delete_folder" : this.browsing ? "> confirm_remove" : "> confirm_delete";
      button(what, true, () => (folder ? void this.removeFolder(item) : void this.remove(item)));
      button("./keep", false, () => {
        this.confirming = false;
        this.renderActions(item);
      });
      return;
    }
    const ask = () => {
      this.confirming = true;
      this.renderActions(item);
    };
    if (this.browsing) button("<- back", false, () => void this.browse(null));
    button(this.settings ? "> settings" : "./settings", !!this.settings, () => {
      this.closeAddTo();
      this.toggleSettings();
      this.renderActions(item);
    });
    if (folder) {
      button("./open", false, () => void this.browse(item.name));
      button("./rename", this.renaming, () => this.startRename(item));
      button("./delete", false, ask);
    } else if (this.browsing) {
      button("./remove", false, ask);
    } else if (!item.builtin) {
      button(this.addTo ? "> add_to" : "./add_to", !!this.addTo, () => {
        if (this.addTo) this.closeAddTo();
        else this.openAddTo(item);
        this.renderActions(item);
      });
      button("./delete", false, ask);
    }
  }

  // ---------- ./add_to: put a wallpaper in a presentation ----------
  private openAddTo(item: MediaItem) {
    if (this.settings) this.toggleSettings();
    const el = document.createElement("div");
    el.className = "ws-panel glass add-to";
    for (const t of ["mousedown", "click", "wheel"] as const) el.addEventListener(t, (e) => e.stopPropagation());
    // Folders that already have it (same file name) show as added.
    const has = this.all.filter((m) => m.kind === "folder" && this.inside(m.name).some((x) => x.id === `${m.name}/${item.id}`));
    this.addTo = { el, id: item.id, added: new Set(has.map((m) => m.name)) };
    this.el.append(el);
    const { h } = this.sizes();
    el.style.top = `calc(50% + ${h / 2 + PANEL_Y}px)`;
    this.renderAddTo(item);
    this.host.settingsShown(true);
  }

  private renderAddTo(item: MediaItem) {
    const a = this.addTo;
    if (!a) return;
    a.el.innerHTML = "";
    const row = document.createElement("div");
    row.className = "ws-row";
    row.append(term("// add_to", "ws-label"));
    const chips = document.createElement("div");
    chips.className = "ws-chips";
    const add = async (folder: string) => {
      const id = await api.addToFolder(item.id, folder).catch(() => null);
      if (!id || this.closed) return;
      a.added.add(folder);
      this.all = await api.listMedia();
      this.renderAddTo(item);
      this.refreshFolderCards();
    };
    for (const f of this.all.filter((m) => m.kind === "folder")) {
      const done = a.added.has(f.name);
      chips.append(cmd(done ? `[${f.name}] added` : f.name, () => !done && void add(f.name), done ? "on" : ""));
    }
    chips.append(
      cmd("+ new_presentation", async () => {
        const name = await api.createFolder(null).catch(() => null);
        if (name) await add(name);
      }),
    );
    row.append(chips);
    a.el.append(row);
  }

  private closeAddTo() {
    if (!this.addTo) return;
    this.addTo.el.remove();
    this.addTo = null;
    this.host.settingsShown(false);
  }

  /** Folder cards show how many items they have: redraw them after adding. */
  private refreshFolderCards() {
    const before = this.items.map((m) => m.id);
    this.items = this.all.filter((m) => (m.folder ?? null) === this.browsing);
    if (this.items.map((m) => m.id).join("|") !== before.join("|")) {
      // A new folder: rebuild the row, keeping the centre card.
      const id = before[this.index];
      this.index = Math.max(0, this.items.findIndex((m) => m.id === id));
      this.build();
    } else this.items.forEach((m, i) => m.kind === "folder" && this.fillCard(this.cards[i], m));
    void this.fillThumbs();
  }

  // ---------- ./rename a folder (typing) ----------
  private startRename(item: MediaItem) {
    if (this.renaming) return;
    this.renaming = true;
    this.host.typing(true);
    const name = this.caption.querySelector<HTMLElement>(".name")!;
    name.innerHTML = "";
    const field = document.createElement("label");
    field.className = "name-field rename";
    const input = document.createElement("input");
    input.value = item.name;
    input.spellcheck = false;
    input.maxLength = 48;
    field.append(term(">"), input);
    name.append(field);
    for (const t of ["mousedown", "click"] as const) field.addEventListener(t, (e) => e.stopPropagation());
    let done = false;
    const finish = async (save: boolean) => {
      if (done) return;
      done = true;
      const to = input.value.trim();
      this.endRename();
      if (save && to && to !== item.name) {
        const renamed = await api.renameFolder(item.name, to).catch(() => null);
        if (renamed && !this.closed) {
          await this.load(`${renamed}/`);
          return;
        }
      }
      this.updateCaption();
    };
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") void finish(true);
      if (e.key === "Escape") void finish(false);
      e.stopPropagation();
    });
    input.addEventListener("blur", () => void finish(true));
    setTimeout(() => input.focus(), 50);
    this.renderActions(item);
  }

  private endRename() {
    if (!this.renaming) return;
    this.renaming = false;
    this.host.typing(false);
  }

  private async removeFolder(item: MediaItem) {
    this.confirming = false;
    const ok = await api.deleteFolder(item.name).catch(() => false);
    if (this.closed) return;
    if (ok) this.host.folderDeleted(item.name);
    const next = this.items[this.index + 1] ?? this.items[this.index - 1];
    await this.load(next?.id ?? null);
  }

  private toggleSettings() {
    if (!this.settings) this.closeAddTo();
    if (this.settings) {
      this.settings.el.remove();
      this.settings = null;
      this.host.settingsShown(false);
    } else {
      this.host.settingsShown(true);
      this.settings = new WallpaperSettingsPanel(this.host.settings, () => this.updatePicks(), () => {
        this.toggleSettings();
        const item = this.items[this.index];
        if (item) this.renderActions(item);
      });
      this.el.append(this.settings.el);
      this.settings.show(this.items[this.index] ?? null);
      const { h } = this.sizes();
      this.settings.el.style.top = `calc(50% + ${h / 2 + PANEL_Y}px)`;
    }
    this.fitLift();
  }

  /** Lift the carousel just enough that the settings panel fits on screen. */
  private fitLift() {
    let lift = 0;
    if (this.settings && !this.settings.el.classList.contains("gone")) {
      this.el.style.setProperty("--lift", "0px");
      const bottom = this.settings.el.getBoundingClientRect().bottom - this.el.getBoundingClientRect().top;
      lift = Math.max(0, bottom - (this.host.area.height - 28));
    }
    this.el.style.setProperty("--lift", `${Math.ceil(lift)}px`);
  }

  /** Into a folder (./open), or back out to the top level (null). */
  private async browse(folder: string | null) {
    const from = this.browsing;
    this.browsing = folder;
    const current = this.host.currentId ?? null;
    // Inside: start at what's playing if it's in there. Back out: on the folder's card.
    await this.load(folder ? (current?.startsWith(`${folder}/`) ? current : null) : from ? `${from}/` : null);
  }

  private async remove(item: MediaItem) {
    this.confirming = false;
    const ok = await api.deleteMedia(item.id).catch(() => false);
    if (this.closed) return;
    if (ok) this.host.deleted(item.id);
    const next = this.items[this.index + 1] ?? this.items[this.index - 1];
    await this.load(next && next.id !== item.id ? next.id : null);
  }

  private onWheel(e: WheelEvent) {
    const now = performance.now();
    if (now - this.lastWheel < 120) return;
    this.lastWheel = now;
    const dir = (e.deltaY || e.deltaX) > 0 ? 1 : -1;
    const n = this.cards.length;
    if (n < 2) return;
    this.dir = dir;
    this.index = (this.index + dir + n) % n;
    this.layout();
  }

  private async add() {
    const added = await api.addMedia(this.browsing);
    if (this.closed) return;
    await this.showAdded(added);
  }

  /** After adding media: centre the first new file and open its settings, marked new. */
  async showAdded(added: string[]) {
    await this.load(added[0] ?? this.items[this.index]?.id ?? null);
    // Just added: straight to its settings, so it can be set up before it's used.
    if (added.length && this.items[this.index]?.id === added[0]) {
      if (!this.settings) this.toggleSettings();
      this.settings?.markNew(added.length);
      const item = this.items[this.index];
      if (item) this.renderActions(item);
    }
  }

  /** The centred card becomes the wallpaper (or starts its presentation), if it isn't already. */
  private applyShown() {
    if (this.applied) return;
    this.applied = true;
    const item = this.items[this.index];
    if (!item) return; // the + add_media card
    if (item.kind === "folder") {
      if (this.host.presentation !== item.name) this.host.applyFolder(item.name);
    } else if (item.id !== this.host.currentId) this.host.apply(item);
  }

  /** Leave the carousel. `apply` false: leave without changing the wallpaper. */
  close(apply = true) {
    if (this.closed) return;
    if (apply) this.applyShown();
    this.closed = true;
    window.removeEventListener("keydown", this.onKey);
    this.preview?.pause();
    this.endRename();
    this.el.remove(); // removes the backdrop blur too: zero cost when closed
    this.host.onClose();
  }
}
