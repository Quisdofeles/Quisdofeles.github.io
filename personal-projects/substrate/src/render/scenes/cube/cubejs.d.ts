// cubejs (MIT, https://github.com/ldez/cubejs): Kociemba's two-phase solver, for the "fast" solve.
declare module "cubejs" {
  export default class Cube {
    constructor();
    move(alg: string): this;
    isSolved(): boolean;
    solve(maxDepth?: number): string;
    static initSolver(): void;
  }
}
