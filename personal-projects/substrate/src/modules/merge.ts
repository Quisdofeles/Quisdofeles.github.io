// Modules that touch edge to edge are drawn as ONE card (user asked): side by side, stacked,
// staggered (Z), L, even a ring (O) with a hole in the middle. Touching only at a corner
// doesn't count.
//
// How: the group's cells on the grid are traced into outline loops (holes included), each
// edge is placed where the card's real edge is (the gutters between members are filled, the
// outside keeps its 16px gutter), corners are rounded both ways (outside and inside), and the
// result clips one smoky-glass element. Its rim and shadow are drawn from the same path. The
// members lose their own glass (.merged). Where two members meet, a divider runs down the
// middle of the old gutter: a dotted line with small + joints at its ends, like a terminal box.
import { GRID, type Box, type Grid } from "./layout";

const SVG = "http://www.w3.org/2000/svg";
type Pt = { x: number; y: number };

/** The edge two boxes share (grid units), or null. */
export function sharedEdge(a: Box, b: Box): { vertical: boolean; at: number; from: number; to: number } | null {
  if (a.x + a.w === b.x || b.x + b.w === a.x) {
    const from = Math.max(a.y, b.y);
    const to = Math.min(a.y + a.h, b.y + b.h);
    if (to > from) return { vertical: true, at: a.x + a.w === b.x ? b.x : a.x, from, to };
  }
  if (a.y + a.h === b.y || b.y + b.h === a.y) {
    const from = Math.max(a.x, b.x);
    const to = Math.min(a.x + a.w, b.x + b.w);
    if (to > from) return { vertical: false, at: a.y + a.h === b.y ? b.y : a.y, from, to };
  }
  return null;
}

/** Groups of boxes (indices) that touch along an edge, directly or through each other. */
export function groupsOf(boxes: Box[]): number[][] {
  const parent = boxes.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (let i = 0; i < boxes.length; i++)
    for (let j = i + 1; j < boxes.length; j++) if (sharedEdge(boxes[i], boxes[j])) parent[find(i)] = find(j);
  const groups = new Map<number, number[]>();
  boxes.forEach((_, i) => {
    const r = find(i);
    groups.set(r, [...(groups.get(r) ?? []), i]);
  });
  return [...groups.values()];
}

/**
 * Outline loops of a set of boxes, in grid units: corner points, each loop going round with the
 * inside on its right (y points down), so holes come out the other way round.
 */
function outline(boxes: Box[]): Pt[][] {
  const cells = new Set<string>();
  for (const b of boxes) for (let x = b.x; x < b.x + b.w; x++) for (let y = b.y; y < b.y + b.h; y++) cells.add(`${x},${y}`);
  const has = (x: number, y: number) => cells.has(`${x},${y}`);
  const out = new Map<string, Pt[]>();
  const add = (x1: number, y1: number, x2: number, y2: number) => {
    const k = `${x1},${y1}`;
    out.set(k, [...(out.get(k) ?? []), { x: x2, y: y2 }]);
  };
  for (const c of cells) {
    const [x, y] = c.split(",").map(Number);
    if (!has(x, y - 1)) add(x, y, x + 1, y);
    if (!has(x + 1, y)) add(x + 1, y, x + 1, y + 1);
    if (!has(x, y + 1)) add(x + 1, y + 1, x, y + 1);
    if (!has(x - 1, y)) add(x, y + 1, x, y);
  }
  const take = (p: Pt, from: Pt | null): Pt | null => {
    const k = `${p.x},${p.y}`;
    const list = out.get(k);
    if (!list?.length) return null;
    let i = 0;
    if (list.length > 1 && from) {
      // Where two corners pinch together, turn right: each part stays its own loop.
      const din = { x: p.x - from.x, y: p.y - from.y };
      const turn = (q: Pt) => din.x * (q.y - p.y) - din.y * (q.x - p.x);
      i = list.reduce((best, q, j) => (turn(q) > turn(list[best]) ? j : best), 0);
    }
    const [next] = list.splice(i, 1);
    if (!list.length) out.delete(k);
    return next;
  };
  const loops: Pt[][] = [];
  while (out.size) {
    const [k] = out.keys();
    const [sx, sy] = k.split(",").map(Number);
    const start = { x: sx, y: sy };
    const pts: Pt[] = [start];
    let prev: Pt | null = null;
    let cur: Pt = start;
    for (;;) {
      const next = take(cur, prev);
      if (!next || (next.x === start.x && next.y === start.y)) break;
      pts.push(next);
      prev = cur;
      cur = next;
    }
    // Keep only the corners.
    const corners = pts.filter((p, i) => {
      const a = pts[(i - 1 + pts.length) % pts.length];
      const b = pts[(i + 1) % pts.length];
      return (p.x - a.x) * (b.y - p.y) - (p.y - a.y) * (b.x - p.x) !== 0;
    });
    if (corners.length >= 4) loops.push(corners);
  }
  return loops;
}

/** A loop in grid units → pixel corners: each edge sits where the card's real edge is. */
function toPixels(g: Grid, loop: Pt[]): Pt[] {
  const n = loop.length;
  // Edge i runs from corner i to corner i+1; the inside is on its right.
  const edgePos = loop.map((p, i) => {
    const q = loop[(i + 1) % n];
    const dx = Math.sign(q.x - p.x);
    const dy = Math.sign(q.y - p.y);
    // right of travel (y down) = (-dy, dx)
    if (dx === 0) return p.x * g.ux + (-dy > 0 ? GRID.gutter : 0); // vertical: inside to the east?
    return p.y * g.uy + (dx > 0 ? GRID.gutter : 0); // horizontal: inside to the south?
  });
  return loop.map((p, i) => {
    const before = edgePos[(i - 1 + n) % n];
    const after = edgePos[i];
    const q = loop[(i + 1) % n];
    const verticalAfter = q.x === p.x;
    return verticalAfter ? { x: after, y: before } : { x: before, y: after };
  });
}

/** An SVG path through pixel corners, every corner rounded (outward or inward) by up to r. */
function roundedPath(loops: Pt[][], r: number, ox: number, oy: number): string {
  let d = "";
  for (const pts of loops) {
    const n = pts.length;
    const seg = (i: number) => {
      const a = pts[i];
      const b = pts[(i + 1) % n];
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      return { x: (b.x - a.x) / len, y: (b.y - a.y) / len, len };
    };
    const corner = (i: number) => {
      const din = seg((i - 1 + n) % n);
      const dout = seg(i);
      const rr = Math.max(0, Math.min(r, din.len / 2, dout.len / 2));
      const p = pts[i];
      const sweep = din.x * dout.y - din.y * dout.x > 0 ? 1 : 0;
      return {
        a: `${(p.x - din.x * rr - ox).toFixed(2)} ${(p.y - din.y * rr - oy).toFixed(2)}`,
        b: `${(p.x + dout.x * rr - ox).toFixed(2)} ${(p.y + dout.y * rr - oy).toFixed(2)}`,
        rr,
        sweep,
      };
    };
    const first = corner(0);
    d += `M${first.b}`;
    for (let k = 1; k <= n; k++) {
      const c = k === n ? first : corner(k);
      d += `L${c.a}A${c.rr.toFixed(2)} ${c.rr.toFixed(2)} 0 0 ${c.sweep} ${c.b}`;
    }
    d += "Z";
  }
  return d;
}

const svg = (tag: string, attrs: Record<string, string | number>) => {
  const e = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  return e;
};

let ids = 0;

/** Draws the merged cards of one monitor's modules (in .modules, behind them). */
export class MergedCards {
  readonly el = document.createElement("div");
  constructor() {
    this.el.className = "merges";
  }

  /** Redraw: `items` are the modules on screen (their grid boxes and elements). */
  render(g: Grid, items: { box: Box; node: HTMLElement }[], radius: number) {
    this.el.replaceChildren();
    for (const it of items) it.node.classList.remove("merged");
    for (const group of groupsOf(items.map((i) => i.box))) {
      if (group.length < 2) continue;
      const members = group.map((i) => items[i]);
      for (const m of members) m.node.classList.add("merged");
      const loops = outline(members.map((m) => m.box)).map((l) => toPixels(g, l));
      const all = loops.flat();
      const x0 = Math.min(...all.map((p) => p.x));
      const y0 = Math.min(...all.map((p) => p.y));
      const w = Math.max(...all.map((p) => p.x)) - x0;
      const h = Math.max(...all.map((p) => p.y)) - y0;
      const d = roundedPath(loops, radius, x0, y0);

      // Shadow: the same shape, dark and blurred, under the glass.
      const pad = 80;
      const shadow = svg("svg", { class: "merge-shadow", width: w + pad * 2, height: h + pad * 2, viewBox: `${-pad} ${-pad} ${w + pad * 2} ${h + pad * 2}` });
      shadow.append(svg("path", { d, "fill-rule": "evenodd" }));
      Object.assign(shadow.style, { left: `${x0 - pad}px`, top: `${y0 - pad + 20}px` });

      // Glass: one element clipped to the shape, with the rim and the dividers drawn inside.
      const glass = document.createElement("div");
      glass.className = "merge-glass";
      Object.assign(glass.style, { left: `${x0}px`, top: `${y0}px`, width: `${w}px`, height: `${h}px`, clipPath: `path(evenodd, "${d}")` });
      const art = svg("svg", { class: "merge-art", width: w, height: h, viewBox: `0 0 ${w} ${h}` });
      const id = `rim${++ids}`;
      const grad = svg("linearGradient", { id, x1: 0, y1: 0, x2: 1, y2: 1 });
      for (const [o, a] of [[0, 0.65], [0.38, 0.1], [0.62, 0.04], [1, 0.35]] as const)
        grad.append(svg("stop", { offset: o, "stop-color": "#fff", "stop-opacity": a }));
      const defs = svg("defs", {});
      defs.append(grad);
      art.append(defs, svg("path", { d, "fill-rule": "evenodd", fill: "none", stroke: `url(#${id})`, "stroke-width": 2 }));
      // Dividers where members meet, down the middle of the old gutter.
      const half = GRID.gutter / 2;
      const inset = 14;
      for (let i = 0; i < members.length; i++)
        for (let j = i + 1; j < members.length; j++) {
          const e = sharedEdge(members[i].box, members[j].box);
          if (!e) continue;
          const u = e.vertical ? g.uy : g.ux;
          const along0 = GRID.gutter + e.from * u + inset;
          const along1 = e.to * u - inset;
          if (along1 - along0 < 8) continue;
          // The earlier member's far edge is at `at` cells (no gutter added), the gutter follows.
          const across = (e.vertical ? e.at * g.ux : e.at * g.uy) + half;
          const P = (a: number, c: number) => (e.vertical ? { x: c - x0, y: a - y0 } : { x: a - x0, y: c - y0 });
          const p0 = P(along0, across);
          const p1 = P(along1, across);
          art.append(svg("line", { class: "divider", x1: p0.x, y1: p0.y, x2: p1.x, y2: p1.y }));
          for (const p of [p0, p1]) {
            art.append(svg("line", { class: "joint", x1: p.x - 3.5, y1: p.y, x2: p.x + 3.5, y2: p.y }));
            art.append(svg("line", { class: "joint", x1: p.x, y1: p.y - 3.5, x2: p.x, y2: p.y + 3.5 }));
          }
        }
      glass.append(art);
      this.el.append(shadow, glass);
    }
  }
}
