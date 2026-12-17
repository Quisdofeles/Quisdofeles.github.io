// A small dark-glass picker panel (effects, transitions, widgets). Click an option to pick
// it; click anywhere outside to close. Placeholder look for now.

export interface PanelOption {
  id: string;
  label: string;
  hint?: string;
}

export function openPanel(
  root: HTMLElement,
  opts: { title: string; options: PanelOption[]; current?: string; anchor?: { left?: number; right?: number; bottom?: number; top?: number } },
  onPick: (id: string) => void,
): () => void {
  const catcher = document.createElement("div");
  catcher.className = "catcher";
  const panel = document.createElement("div");
  panel.className = "panel";
  if (opts.anchor) {
    for (const [k, v] of Object.entries(opts.anchor)) panel.style.setProperty(k, `${v}px`);
    if (opts.anchor.left !== undefined) panel.style.right = "auto";
    if (opts.anchor.top !== undefined) panel.style.bottom = "auto";
  }
  const h = document.createElement("h3");
  h.textContent = opts.title;
  panel.append(h);
  for (const o of opts.options) {
    const b = document.createElement("button");
    b.className = "opt" + (o.id === opts.current ? " current" : "");
    b.textContent = o.label;
    if (o.hint) {
      const s = document.createElement("small");
      s.textContent = o.hint;
      b.append(s);
    }
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      close();
      onPick(o.id);
    });
    panel.append(b);
  }
  const close = () => {
    catcher.remove();
    panel.remove();
  };
  catcher.addEventListener("click", close);
  catcher.addEventListener("mousedown", (e) => e.button === 1 && close());
  root.append(catcher, panel);
  return close;
}
