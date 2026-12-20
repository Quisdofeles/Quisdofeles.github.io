// Works out solves off the page's thread (the "fast" solver builds its tables once, ~1s).
//   in:  { id, method: "fast" | "human", history: "R U F2 ..." }  (moves since solved)
//   out: { id, moves: "..." } or { id, error }
import Cube from "cubejs";
import { apply, format, parse, solved } from "./model";
import { solveHuman } from "./human";

let fastReady = false;

self.onmessage = (e: MessageEvent<{ id: number; method: "fast" | "human"; history: string }>) => {
  const { id, method, history } = e.data;
  try {
    let moves: string;
    if (method === "fast") {
      const c = new Cube();
      if (history.trim()) c.move(history);
      if (c.isSolved()) moves = "";
      else {
        if (!fastReady) {
          Cube.initSolver();
          fastReady = true;
        }
        moves = c.solve();
      }
    } else {
      moves = format(solveHuman(apply(solved(), parse(history))));
    }
    self.postMessage({ id, moves });
  } catch (err) {
    self.postMessage({ id, error: String(err) });
  }
};
