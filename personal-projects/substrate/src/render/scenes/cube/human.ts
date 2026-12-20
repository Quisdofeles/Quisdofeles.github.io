// "human" solve: layer by layer, the way a person learns it (white cross on the bottom, white
// corners, middle edges, then the yellow side: cross, edges, corners placed, corners twisted).
// Each step uses the moves and short algorithms a person would, chosen by a small search from
// the cube's real state (not the scramble played backwards).
import { apply, clone, format, invert, isSolved, parse, simplify, solved, type CubeState, type Face, type Move } from "./model";

const ALL: Move[] = [];
for (const f of ["U", "R", "F", "D", "L", "B"] as Face[]) for (const t of [1, 2, 3] as const) ALL.push({ face: f, turns: t });

/** A move or algorithm, precomputed as one permutation. */
interface Macro {
  moves: Move[];
  perm: CubeState;
}
const macro = (alg: string | Move[]): Macro => {
  const moves = typeof alg === "string" ? parse(alg) : alg;
  return { moves, perm: apply(solved(), moves) };
};

function mul(s: CubeState, m: CubeState): CubeState {
  const o: CubeState = { cp: new Array(8), co: new Array(8), ep: new Array(12), eo: new Array(12) };
  for (let i = 0; i < 8; i++) {
    o.cp[i] = s.cp[m.cp[i]];
    o.co[i] = (s.co[m.cp[i]] + m.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    o.ep[i] = s.ep[m.ep[i]];
    o.eo[i] = (s.eo[m.ep[i]] + m.eo[i]) % 2;
  }
  return o;
}

/** The same algorithm done from another side (turned round the U axis k quarter turns). */
const SIDE: Record<string, string> = { F: "R", R: "B", B: "L", L: "F", U: "U", D: "D" };
function fromSide(alg: string, k: number) {
  return alg.replace(/[FRBLUD]/g, (f) => {
    let x = f;
    for (let i = 0; i < k; i++) x = SIDE[x];
    return x;
  });
}

const U_TURNS = ["U", "U'", "U2"].map(macro);
const MOVES18 = ALL.map((m) => macro([m]));

// Where a corner / edge piece is after a macro: slot and twist.
const cornerAt = (s: CubeState, piece: number) => {
  const i = s.cp.indexOf(piece);
  return { i, o: s.co[i] };
};
const edgeAt = (s: CubeState, piece: number) => {
  const i = s.ep.indexOf(piece);
  return { i, o: s.eo[i] };
};

/** Shortest list of macros (breadth first) that reaches `goal`, judged on `key` states. */
function bfs(start: CubeState, macros: Macro[], key: (s: CubeState) => string, goal: (s: CubeState) => boolean, limit = 12): Move[] | null {
  if (goal(start)) return [];
  const seen = new Set([key(start)]);
  let frontier: { s: CubeState; path: number[] }[] = [{ s: start, path: [] }];
  for (let depth = 0; depth < limit; depth++) {
    const next: typeof frontier = [];
    for (const n of frontier) {
      for (let k = 0; k < macros.length; k++) {
        const s = mul(n.s, macros[k].perm);
        const kk = key(s);
        if (seen.has(kk)) continue;
        seen.add(kk);
        const path = [...n.path, k];
        if (goal(s)) return path.flatMap((i) => macros[i].moves);
        next.push({ s, path });
      }
    }
    frontier = next;
  }
  return null;
}

// ---------- 1. Cross: the four white (D) edges, one at a time, fewest moves ----------

/** Moves needed to bring one edge home on its own, for every place and flip it can be in. */
const edgeDist = (piece: number) => {
  const d = new Map<string, number>();
  let frontier = [solved()];
  d.set(`${piece}:0`, 0);
  for (let depth = 1; frontier.length; depth++) {
    const next: CubeState[] = [];
    for (const s of frontier)
      for (const m of MOVES18) {
        const t = mul(s, m.perm);
        const at = edgeAt(t, piece);
        const k = `${at.i}:${at.o}`;
        if (d.has(k)) continue;
        d.set(k, depth);
        next.push(t);
      }
    frontier = next;
  }
  return d;
};
const CROSS = [4, 5, 6, 7];
let crossDist: Map<string, number>[] | null = null;

function solveCross(s: CubeState): Move[] {
  crossDist ??= CROSS.map(edgeDist);
  const out: Move[] = [];
  const done: number[] = [];
  const h = (st: CubeState, set: number[]) =>
    Math.max(0, ...set.map((p) => {
      const at = edgeAt(st, p);
      return crossDist![p - 4].get(`${at.i}:${at.o}`)!;
    }));
  while (done.length < 4) {
    // The edge that's quickest to place next (like a person picking the easy one first).
    const left = CROSS.filter((p) => !done.includes(p));
    let best: { p: number; path: Move[] } | null = null;
    for (const p of left) {
      const set = [...done, p];
      const path = idaStar(s, set, h);
      if (path && (!best || path.length < best.path.length)) best = { p, path };
    }
    if (!best) throw new Error("cross");
    out.push(...best.path);
    s = apply(s, best.path);
    done.push(best.p);
  }
  return out;
}

function idaStar(start: CubeState, set: number[], h: (s: CubeState, set: number[]) => number): Move[] | null {
  const path: Move[] = [];
  const solvedSet = (s: CubeState) => set.every((p) => s.ep[p] === p && s.eo[p] === 0);
  const dfs = (s: CubeState, g: number, bound: number): boolean => {
    if (g + h(s, set) > bound) return false;
    if (solvedSet(s)) return true;
    const last = path[path.length - 1];
    for (let k = 0; k < MOVES18.length; k++) {
      const m = ALL[k];
      if (last && last.face === m.face) continue;
      path.push(m);
      if (dfs(mul(s, MOVES18[k].perm), g + 1, bound)) return true;
      path.pop();
    }
    return false;
  };
  for (let bound = 0; bound <= 9; bound++) if (dfs(start, 0, bound)) return path;
  return null;
}

// ---------- 2. White corners: bring above the slot, then "R U R' U'" until it drops in ----------

const D_CORNERS: { piece: number; triggers: string[] }[] = [
  { piece: 4, triggers: ["R U R' U'", "F' U' F U"] }, // DFR
  { piece: 5, triggers: ["L' U' L U", "F U F' U'"] }, // DLF
  { piece: 6, triggers: ["L U L' U'", "B' U' B U"] }, // DBL
  { piece: 7, triggers: ["R' U' R U", "B U B' U'"] }, // DRB
];

function solveCorners(s: CubeState): Move[] {
  const out: Move[] = [];
  const done = new Set<number>();
  for (const c of D_CORNERS) if (s.cp[c.piece] === c.piece && s.co[c.piece] === 0) done.add(c.piece);
  while (done.size < 4) {
    // Triggers of open slots only (they never disturb the cross or a finished corner).
    const macros = [...U_TURNS];
    for (const c of D_CORNERS) if (!done.has(c.piece)) for (const t of c.triggers) macros.push(macro(t), macro(invert(parse(t))));
    let best: { p: number; path: Move[] } | null = null;
    for (const c of D_CORNERS) {
      if (done.has(c.piece)) continue;
      const path = bfs(s, macros, (x) => {
        const a = cornerAt(x, c.piece);
        return `${a.i}:${a.o}`;
      }, (x) => x.cp[c.piece] === c.piece && x.co[c.piece] === 0);
      if (path && (!best || path.length < best.path.length)) best = { p: c.piece, path };
    }
    if (!best) throw new Error("corners");
    out.push(...best.path);
    s = apply(s, best.path);
    done.add(best.p);
  }
  return out;
}

// ---------- 3. Middle edges: line it up, then the right- or left-hand insert ----------

const RIGHT = "U R U' R' U' F' U F";
const LEFT = "U' L' U L U F U' F'";
// Slot FR 8, FL 9, BL 10, BR 11: the inserts that put an edge there (from each side face).
const SLOTS: { piece: number; algs: string[] }[] = [
  { piece: 8, algs: [fromSide(RIGHT, 0), fromSide(LEFT, 1)] },
  { piece: 9, algs: [fromSide(LEFT, 0), fromSide(RIGHT, 3)] },
  { piece: 10, algs: [fromSide(RIGHT, 2), fromSide(LEFT, 3)] },
  { piece: 11, algs: [fromSide(RIGHT, 1), fromSide(LEFT, 2)] },
];

function solveMiddle(s: CubeState): Move[] {
  const out: Move[] = [];
  const done = new Set<number>();
  for (const e of SLOTS) if (s.ep[e.piece] === e.piece && s.eo[e.piece] === 0) done.add(e.piece);
  while (done.size < 4) {
    const macros = [...U_TURNS];
    for (const e of SLOTS) if (!done.has(e.piece)) for (const a of e.algs) macros.push(macro(a));
    let best: { p: number; path: Move[] } | null = null;
    for (const e of SLOTS) {
      if (done.has(e.piece)) continue;
      const path = bfs(s, macros, (x) => {
        const a = edgeAt(x, e.piece);
        return `${a.i}:${a.o}`;
      }, (x) => x.ep[e.piece] === e.piece && x.eo[e.piece] === 0);
      if (path && (!best || path.length < best.path.length)) best = { p: e.piece, path };
    }
    if (!best) throw new Error("middle");
    out.push(...best.path);
    s = apply(s, best.path);
    done.add(best.p);
  }
  return out;
}

// ---------- 4-7. The yellow side ----------

const llEdges = (s: CubeState) => `${s.ep.slice(0, 4)}|${s.eo.slice(0, 4)}`;

function lastLayer(s: CubeState): Move[] {
  const out: Move[] = [];
  const step = (macros: Macro[], key: (x: CubeState) => string, goal: (x: CubeState) => boolean, name: string) => {
    const p = bfs(s, macros, key, goal, 14);
    if (!p) throw new Error(name);
    out.push(...p);
    s = apply(s, p);
  };
  // 4. Yellow cross: F R U R' U' F' (with U turns to set it up).
  step([...U_TURNS, macro("F R U R' U' F'")], llEdges, (x) => x.eo.slice(0, 4).every((o) => o === 0), "yellow_cross");
  // 5. Yellow edges in place: R U R' U R U2 R'.
  step([...U_TURNS, macro("R U R' U R U2 R'")], llEdges, (x) => [0, 1, 2, 3].every((i) => x.ep[i] === i), "yellow_edges");
  // 6. Corners to their places: U R U' L' U R' U' L, from whichever side.
  const cycle = "U R U' L' U R' U' L";
  step([0, 1, 2, 3].map((k) => macro(fromSide(cycle, k))), (x) => `${x.cp.slice(0, 4)}`, (x) => [0, 1, 2, 3].every((i) => x.cp[i] === i), "yellow_corners");
  // 7. Twist each corner at the front right with (R' D' R D) x2 until yellow is on top, then U.
  for (let k = 0; k < 4; k++) {
    let guard = 0;
    while (s.co[0] !== 0 && guard++ < 6) {
      const a = parse("R' D' R D R' D' R D"); // twice: once leaves a bottom corner swapped in
      out.push(...a);
      s = apply(s, a);
    }
    out.push({ face: "U", turns: 1 });
    s = apply(s, "U");
  }
  return out;
}

/** A layer-by-layer solution for this state. */
export function solveHuman(start: CubeState): Move[] {
  if (isSolved(start)) return [];
  let s = clone(start);
  const out: Move[] = [];
  const okE = (x: CubeState, ps: number[]) => ps.every((p) => x.ep[p] === p && x.eo[p] === 0);
  const okC = (x: CubeState, ps: number[]) => ps.every((p) => x.cp[p] === p && x.co[p] === 0);
  const checks: ((x: CubeState) => boolean)[] = [
    (x) => okE(x, CROSS),
    (x) => okE(x, CROSS) && okC(x, [4, 5, 6, 7]),
    (x) => okE(x, [...CROSS, 8, 9, 10, 11]) && okC(x, [4, 5, 6, 7]),
    isSolved,
  ];
  const stages = [solveCross, solveCorners, solveMiddle, lastLayer];
  for (let i = 0; i < stages.length; i++) {
    const m = stages[i](s);
    out.push(...m);
    s = apply(s, m);
    if (!checks[i](s)) throw new Error(`human solve: stage ${i + 1} didn't finish (${format(m)})`);
  }
  const sol = simplify(out);
  if (!isSolved(apply(clone(start), sol))) throw new Error(`human solve failed: ${format(sol)}`);
  return sol;
}
