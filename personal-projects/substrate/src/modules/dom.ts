// Small DOM helpers shared by modules.
export const el = (tag: string, cls?: string, text?: string) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};

export const setText = (e: HTMLElement, text: string) => {
  if (e.textContent !== text) e.textContent = text;
};

/** Run `fn` now and then at the start of every minute (or second). Returns a stop function. */
export function everyTick(fn: () => void, unit: "minute" | "second" = "minute"): () => void {
  let timer = 0;
  const ms = unit === "minute" ? 60_000 : 1000;
  const tick = () => {
    fn();
    timer = window.setTimeout(tick, ms - (Date.now() % ms) + 15);
  };
  tick();
  return () => clearTimeout(timer);
}

/** "shiremanstown" → "@shiremanstown_" (lowercase, spaces become _). */
export const handle = (city: string) => `@${city.trim().toLowerCase().replace(/\s+/g, "_") || "somewhere"}_`;
