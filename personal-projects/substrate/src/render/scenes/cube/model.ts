// A 3x3 cube as pieces (Kociemba's cubie model): which corner/edge sits in each slot and how it
// is twisted. Moves are the six face turns in standard notation ("R", "U'", "F2"...).
//
// Slots: corners URF UFL ULB UBR DFR DLF DBL DRB (0-7), edges UR UF UL UB DR DF DL DB FR FL BL BR
// (0-11). cp[i] = the corner in slot i, co[i] its twist (0-2); ep/eo the same for edges (0-1).

export interface CubeState {
  cp: number[];
  co: number[];
  ep: number[];
  eo: number[];
}

export const FACES = ["U", "R", "F", "D", "L", "B"] as const;
export type Face = (typeof FACES)[number];

const z8 = [0, 0, 0, 0, 0, 0, 0, 0];
const z12 = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
// The quarter turn of each face, "replaced by" form: after the move slot i holds what was in cp[i].
const BASIC: Record<Face, CubeState> = {
  U: { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: z8, ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: z12 },
  R: { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: z12 },
  F: { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  D: { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: z8, ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: z12 },
  L: { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: z12 },
  B: { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
};

export const solved = (): CubeState => ({
  cp: [0, 1, 2, 3, 4, 5, 6, 7],
  co: [...z8],
  ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
  eo: [...z12],
});

export const clone = (s: CubeState): CubeState => ({ cp: [...s.cp], co: [...s.co], ep: [...s.ep], eo: [...s.eo] });

function quarter(s: CubeState, m: CubeState): CubeState {
  const o = solved();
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

/** A move: face and quarter turns (1 = clockwise, 2 = half, 3 = counter-clockwise). */
export interface Move {
  face: Face;
  turns: 1 | 2 | 3;
}

export const moveName = (m: Move) => m.face + (m.turns === 1 ? "" : m.turns === 2 ? "2" : "'");

export function parse(alg: string): Move[] {
  const out: Move[] = [];
  for (const tok of alg.trim().split(/\s+/)) {
    if (!tok) continue;
    const face = tok[0] as Face;
    if (!FACES.includes(face)) throw new Error(`bad move ${tok}`);
    const t = tok.slice(1);
    out.push({ face, turns: t === "2" ? 2 : t === "'" ? 3 : 1 });
  }
  return out;
}

export const format = (ms: Move[]) => ms.map(moveName).join(" ");

export function apply(s: CubeState, moves: Move[] | string): CubeState {
  for (const m of typeof moves === "string" ? parse(moves) : moves) for (let k = 0; k < m.turns; k++) s = quarter(s, BASIC[m.face]);
  return s;
}

export const invert = (ms: Move[]): Move[] => [...ms].reverse().map((m) => ({ face: m.face, turns: (4 - m.turns) as 1 | 2 | 3 }));

/** Merge neighbours on the same face (R R -> R2, R R' -> nothing). */
export function simplify(ms: Move[]): Move[] {
  const out: Move[] = [];
  for (const m of ms) {
    const last = out[out.length - 1];
    if (last && last.face === m.face) {
      const t = (last.turns + m.turns) % 4;
      out.pop();
      if (t) out.push({ face: m.face, turns: t as 1 | 2 | 3 });
    } else out.push({ ...m });
  }
  return out;
}

export function isSolved(s: CubeState) {
  for (let i = 0; i < 8; i++) if (s.cp[i] !== i || s.co[i]) return false;
  for (let i = 0; i < 12; i++) if (s.ep[i] !== i || s.eo[i]) return false;
  return true;
}

/** A random scramble of `n` moves (no face twice in a row, no needless pairs like R L R). */
export function randomScramble(n: number, rand: () => number = Math.random): Move[] {
  const opposite: Record<Face, Face> = { U: "D", D: "U", R: "L", L: "R", F: "B", B: "F" };
  const out: Move[] = [];
  while (out.length < n) {
    const face = FACES[Math.floor(rand() * 6)];
    const a = out[out.length - 1];
    const b = out[out.length - 2];
    if (a && (a.face === face || (opposite[a.face] === face && b?.face === face))) continue;
    out.push({ face, turns: (1 + Math.floor(rand() * 3)) as 1 | 2 | 3 });
  }
  return out;
}
