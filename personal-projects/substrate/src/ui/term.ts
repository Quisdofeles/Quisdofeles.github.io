// Terminal text: every small label in Substrate reads like code. Words are brighter
// (--ink-word, ~66% white), programming symbols are dimmer (--ink-sym, ~38% white):
//
//   // thursday     > local_time     [pm]     hi:38° | lo:27°     @shiremanstown_
//
// A "word" is letters/digits (with ° and %), joined by _ inside snake_case, or by . between
// digits (31.8). Everything else — / > [ ] @ ~ : | . and a trailing _ — is a symbol.

const WORD = /[\p{L}\p{N}°%]+(?:(?:_|(?<=\d)\.(?=\d))[\p{L}\p{N}°%]+)*/gu;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** HTML for one piece of terminal text. */
export function termHtml(text: string): string {
  let out = "";
  let last = 0;
  for (const m of text.matchAll(WORD)) {
    if (m.index! > last) out += `<span class="sym">${esc(text.slice(last, m.index))}</span>`;
    out += esc(m[0]);
    last = m.index! + m[0].length;
  }
  if (last < text.length) out += `<span class="sym">${esc(text.slice(last))}</span>`;
  return out;
}

/** Set an element's text as terminal text (skips the DOM write when nothing changed). */
export function setTerm(el: HTMLElement, text: string) {
  if (el.dataset.t === text) return;
  el.dataset.t = text;
  el.innerHTML = termHtml(text);
}

/** A new element showing terminal text. */
export function term(text: string, cls = "", tag = "span"): HTMLElement {
  const el = document.createElement(tag);
  el.className = `t ${cls}`.trim();
  setTerm(el, text);
  return el;
}

/** A button that reads like a command. */
export function cmd(text: string, onClick: (e: MouseEvent) => void, cls = ""): HTMLButtonElement {
  const b = document.createElement("button");
  b.className = `cmd t ${cls}`.trim();
  setTerm(b, text);
  b.addEventListener("click", (e) => {
    e.stopPropagation();
    onClick(e);
  });
  return b;
}
