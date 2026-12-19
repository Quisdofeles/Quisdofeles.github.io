// The media switcher: a 3D coverflow carousel of smoky glass cards, floating over the viewport.
// The media keeps playing full size underneath; the backdrop blur exists only while open.
//
// Scroll or click a side card to spin. Click the centre card to apply. Click empty space to close.
// Under the centre card: ./settings opens that wallpaper's settings (effect, entrance, exit,
// connect, fit: ui/wallpaper_settings.ts) in a panel below; ./delete (asks once:
// > confirm_delete) removes the file to the Recycle Bin.
import { api, fileUrl, mediaUrl, type MediaItem } from "../bridge";
import { makeThumb, subtitle } from "../media/library";
import type { Rect } from "../modules/layout";
import { setTerm, termHtml } from "./term";
import { WallpaperSettingsPanel, type SettingsHost } from "./wallpaper_settings";

export interface SwitcherHost {
  /** Area to cover (CSS px, relative to the overlay root). */
  area: Rect;
  currentId: string | null | undefined;
  apply(item: MediaItem): void;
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
  private index = 0;
  private lastWheel = 0;
  private preview: HTMLVideoElement | null = null;
  private closed = false;
  private settings: WallpaperSettingsPanel | null = null;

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

    await this.load(this.host.currentId ?? null);
  }

  private async load(selectId: string | null) {
    this.items = await api.listMedia();
    const i = this.items.findIndex((m) => m.id === selectId);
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
    const { w, h } = this.sizes();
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
          this.index = i;
          this.layout();
        } else if (item === ADD) {
          void this.add();
        } else {
          this.host.apply(item);
          this.close();
        }
      });
      this.rail.append(card);
      this.cards.push(card);
    });
    this.caption.style.top = `calc(50% + ${h / 2 - 6}px)`;
    this.actions.style.top = `calc(50% + ${h / 2 + 62}px)`;
    if (this.settings) this.settings.el.style.top = `calc(50% + ${h / 2 + 104}px)`;
    this.layout();
  }

  private fillCard(card: HTMLElement, item: MediaItem) {
    if (item.thumb) {
      card.innerHTML = `<img src="${fileUrl(item.thumb)}" alt="">`;
    } else {
      card.innerHTML = `<div class="placeholder"><span class="t">${termHtml(`// ${item.kind}`)}</span></div>`;
    }
  }

  private async fillThumbs() {
    for (const [i, item] of this.items.entries()) {
      if (this.closed) return;
      if (item.thumb || item.kind === "scene") continue;
      const thumb = await makeThumb(item);
      if (thumb) {
        item.thumb = thumb;
        if (i !== this.index || item.kind !== "video") this.fillCard(this.cards[i], item);
        if (i === this.index) this.updateCaption();
      }
    }
  }

  /** Position every card: centre big and flat, sides tilted away and shrinking. */
  private layout() {
    const { spacing, w } = this.sizes();
    this.cards.forEach((card, i) => {
      const o = i - this.index;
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
    this.settings?.show(item?.id ?? null);
    this.settings?.el.classList.toggle("gone", !item);
    this.fitLift();
    if (!item) {
      this.caption.innerHTML = `<div class="name t">${termHtml("> add_media")}</div><div class="sub t">${termHtml("images | videos | shaders | 3d_scenes")}</div>`;
      this.actions.style.display = "none";
      return;
    }
    this.caption.innerHTML = `<div class="name t"></div><div class="sub t"></div>`;
    setTerm(this.caption.querySelector<HTMLElement>(".name")!, `> ${item.name}`);
    setTerm(this.caption.querySelector<HTMLElement>(".sub")!, subtitle(item));
    this.renderActions(item);
  }

  private renderActions(item: MediaItem) {
    this.actions.style.display = "flex";
    this.actions.innerHTML = "";
    if (!this.confirming) {
      const s = document.createElement("button");
      s.className = "cmd t" + (this.settings ? " on" : "");
      setTerm(s, this.settings ? "> settings" : "./settings");
      s.addEventListener("click", (e) => {
        e.stopPropagation();
        this.toggleSettings();
        this.renderActions(item);
      });
      this.actions.append(s);
    }
    const b = document.createElement("button");
    b.className = "cmd t" + (this.confirming ? " on" : "");
    setTerm(b, this.confirming ? "> confirm_delete" : "./delete");
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      if (!this.confirming) {
        this.confirming = true;
        this.renderActions(item);
      } else void this.remove(item);
    });
    this.actions.append(b);
    if (this.confirming) {
      const c = document.createElement("button");
      c.className = "cmd t";
      setTerm(c, "./keep");
      c.addEventListener("click", (e) => {
        e.stopPropagation();
        this.confirming = false;
        this.renderActions(item);
      });
      this.actions.append(c);
    }
  }

  private toggleSettings() {
    if (this.settings) {
      this.settings.el.remove();
      this.settings = null;
      this.host.settingsShown(false);
    } else {
      this.host.settingsShown(true);
      this.settings = new WallpaperSettingsPanel(this.host.settings, () => {
        this.toggleSettings();
        const item = this.items[this.index];
        if (item) this.renderActions(item);
      });
      this.el.append(this.settings.el);
      this.settings.show(this.items[this.index]?.id ?? null);
      const { h } = this.sizes();
      this.settings.el.style.top = `calc(50% + ${h / 2 + 104}px)`;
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
    const next = Math.min(this.cards.length - 1, Math.max(0, this.index + dir));
    if (next !== this.index) {
      this.index = next;
      this.layout();
    }
  }

  private async add() {
    const added = await api.addMedia();
    if (this.closed) return;
    await this.load(added[0] ?? this.items[this.index]?.id ?? null);
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.preview?.pause();
    this.el.remove(); // removes the backdrop blur too: zero cost when closed
    this.host.onClose();
  }
}
