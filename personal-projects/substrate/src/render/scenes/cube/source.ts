// The puzzle cube as a wallpaper (v0.14). It scrambles only when shaken (dragged quickly back
// and forth a few times) or on ./scramble, waits a few seconds, then solves itself move by move
// from its real state (worker), unhurried, with a short rest after each turn. Turning the view
// never pauses it. It drifts round slowly the whole time.
//
// Every monitor shows the same cube: the first wallpaper window ("wall-N-0") runs it and tells
// the others each move as it starts; they only play what they're told (and ask for the whole
// state when they start). A shake or ./scramble on a follower is sent to the leader.
// Draws nothing when nothing moves (no spin, no turn, camera still).
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { uploadTexture } from "../../gl";
import type { FrameInfo } from "../../types";
import { motionOn, moveValue, type Motion } from "../../effects/motion";
import { CUBE, CUBE_ID, sceneOptions, sceneValues, type InteractiveSource, type SceneSettings } from "../builtin";
import { Orbit, viewSettings } from "../orbit";
import { apply, format, isSolved, parse, randomScramble, solved, type Move } from "./model";
import type { CubeView, StickerStyle } from "./view";

/** After a scramble finishes, this long before solving starts (dragging doesn't hold it up). */
const SOLVE_WAIT = 3000;
/** Scramble turns: quick and snappy. */
const SCRAMBLE_TURN = 0.15;
/** A shake: this many direction changes, each this soon after the last, each stroke this long. */
const SHAKE_TURNS = 4;
const SHAKE_GAP = 450;
const SHAKE_STROKE = 45;
/** Moves in a shake's scramble; each extra back-and-forth adds a few, up to the cap. */
const SHAKE_MOVES = 14;
const SHAKE_MORE = 3;
const SHAKE_CAP = 30;

/** Back-and-forth along one axis of the drag: counts quick direction changes. */
class Swing {
  private p = 0;
  private peak = 0;
  private dir = 0;
  turns = 0;
  last = 0;
  /** CSS px moved; returns true on a direction change. */
  add(d: number, now: number) {
    this.p += d;
    if (!this.dir) {
      if (Math.abs(this.p) > SHAKE_STROKE) {
        this.dir = Math.sign(this.p);
        this.peak = this.p;
      }
      return false;
    }
    if ((this.p - this.peak) * this.dir > 0) this.peak = this.p;
    else if ((this.peak - this.p) * this.dir > SHAKE_STROKE) {
      this.dir = -this.dir;
      this.peak = this.p;
      this.turns = now - this.last < SHAKE_GAP ? this.turns + 1 : 1;
      this.last = now;
      return true;
    }
    return false;
  }
  reset() {
    this.p = this.peak = this.dir = this.turns = 0;
  }
}

type Phase = "solved" | "scrambling" | "waiting" | "thinking" | "solving";

type Msg =
  | { k: "hello" }
  | { k: "state"; history: string; spin: number; turn: { m: string; dur: number; hold: number } | null }
  | { k: "move"; m: string; dur: number; hold: number; spin: number }
  | { k: "scramble"; n: number; more?: boolean };

let worker: Worker | null = null;
let nextId = 1;
const waiting = new Map<number, (r: { moves?: string; error?: string }) => void>();
function solve(method: string, history: Move[]): Promise<Move[]> {
  worker ??= (() => {
    const w = new Worker(new URL("./solver.worker.ts", import.meta.url), { type: "module" });
    w.onmessage = (e) => {
      waiting.get(e.data.id)?.(e.data);
      waiting.delete(e.data.id);
    };
    return w;
  })();
  const id = nextId++;
  return new Promise((res, rej) => {
    waiting.set(id, (r) => (r.error !== undefined ? rej(new Error(r.error)) : res(parse(r.moves ?? ""))));
    worker!.postMessage({ id, method, history: format(history) });
  });
}

export class CubeSource implements InteractiveSource {
  readonly kind = "scene" as const;
  width = 0;
  height = 0;
  orbit: Orbit | null = null;
  private sender: ((msg: unknown) => void) | null = null;
  /** Messages from before main.ts connected us (sent as soon as it does). */
  private outbox: Msg[] = [];
  private view: CubeView | null = null;
  private canvas = document.createElement("canvas");
  private tex: WebGLTexture | null = null;
  private requestFrame: () => void = () => {};
  private leader = false;
  private values: Record<string, number>;
  private motion: Record<string, Motion>;
  private options: Record<string, string | boolean>;
  private moved: Record<string, number> = {};
  /** Moves since solved (the cube's real state), turns already finished. */
  private history: Move[] = [];
  /** dur = the turn itself (s), hold = the rest after it before the next one. */
  private queue: { m: Move; dur: number; hold: number }[] = [];
  private turn: { m: Move; dur: number; hold: number; el: number } | null = null;
  private swing = { x: new Swing(), y: new Swing() };
  /** Moves this shake has asked for so far (0 = not shaking yet), and when it last did. */
  private shook = { n: 0, at: 0 };
  private phase: Phase = "solved";
  private at = Date.now();
  private token = 0;
  private spin = 0;
  private dirty = true;
  private timer = 0;
  private time = 0;

  constructor(private settings: SceneSettings | undefined) {
    this.values = sceneValues(CUBE, settings);
    this.motion = { ...(settings?.motion ?? {}) };
    this.options = sceneOptions(CUBE, settings);
  }

  async init(gl: WebGL2RenderingContext, requestFrame: () => void) {
    this.requestFrame = () => {
      this.dirty = true;
      requestFrame();
    };
    this.leader = /-0$/.test(getCurrentWebviewWindow().label);
    const { CubeView } = await import("./view");
    this.canvas.width = 1280;
    this.canvas.height = 720;
    this.view = new CubeView(this.canvas);
    this.view.setStyle(this.options.style as StickerStyle);
    this.orbit = new Orbit(viewSettings(this.settings?.view), { yaw: 0.65, pitch: 0.45 }, this.requestFrame);
    this.tex = gl.createTexture()!;
    if (this.leader) this.post(this.snapshot());
    else this.post({ k: "hello" });
  }

  // ---------- settings ----------

  configure(s: SceneSettings | undefined) {
    this.settings = s;
    this.values = sceneValues(CUBE, s);
    this.motion = { ...(s?.motion ?? {}) };
    this.options = sceneOptions(CUBE, s);
    this.view?.setStyle(this.options.style as StickerStyle);
    this.orbit?.configure(viewSettings(s?.view));
    this.requestFrame();
  }

  live(key: string) {
    return motionOn(this.motion[key]) ? (this.moved[key] ?? null) : null;
  }

  private value(key: string) {
    const p = CUBE.params.find((x) => x.key === key)!;
    const m = this.motion[key];
    const v = motionOn(m) ? moveValue(m, this.values[key], p.min, p.max, this.time, `${CUBE_ID}:${key}`) : this.values[key];
    this.moved[key] = v;
    return v;
  }
  // ---------- input ----------

  /** Every drag move: shaking it back and forth quickly scrambles it; a calm drag only turns the view. */
  drag(dx: number, dy: number) {
    const now = performance.now();
    // A pause ends a shake (a slow back-and-forth never counts: see Swing).
    if (this.shook.n && now - this.shook.at > SHAKE_GAP * 2) this.shook.n = 0;
    for (const [s, d] of [
      [this.swing.x, dx],
      [this.swing.y, dy],
    ] as const) {
      if (!s.add(d, now) || s.turns < SHAKE_TURNS) continue;
      if (!this.shook.n) {
        this.shook.n = SHAKE_MOVES;
        this.askScramble(SHAKE_MOVES);
      } else if (this.shook.n < SHAKE_CAP) {
        const more = Math.min(SHAKE_MORE, SHAKE_CAP - this.shook.n);
        this.shook.n += more;
        this.askScramble(more, true);
      }
      this.shook.at = now;
    }
  }

  get shaking() {
    return this.shook.n > 0 && performance.now() - this.shook.at < SHAKE_GAP * 2;
  }

  command(id: string) {
    if (id === "scramble") this.askScramble(22);
  }

  /** more = add to a scramble already playing (the same shake going on). */
  private askScramble(n: number, more = false) {
    if (this.leader) this.scramble(n, more);
    else this.post({ k: "scramble", n, more });
  }

  receive(raw: unknown) {
    const msg = raw as Msg;
    if (this.leader) {
      if (msg.k === "hello") this.post(this.snapshot());
      else if (msg.k === "scramble") this.scramble(msg.n, !!msg.more);
      return;
    }
    if (msg.k === "state") {
      // Catch up at once: the moves so far, the one turning now.
      this.queue = [];
      this.turn = null;
      this.history = parse(msg.history);
      this.view?.reset(this.history);
      this.spin = msg.spin;
      if (msg.turn) this.queue.push({ m: parse(msg.turn.m)[0], dur: msg.turn.dur, hold: msg.turn.hold });
      this.requestFrame();
    } else if (msg.k === "move") {
      this.queue.push({ m: parse(msg.m)[0], dur: msg.dur, hold: msg.hold ?? 0 });
      // Drift back into step with the leader, gently.
      let d = msg.spin - this.spin;
      d -= Math.round(d / (2 * Math.PI)) * 2 * Math.PI;
      this.spin += d * 0.5;
      this.requestFrame();
    }
  }

  get send() {
    return this.sender;
  }
  set send(fn: ((msg: unknown) => void) | null) {
    this.sender = fn;
    if (fn) for (const m of this.outbox.splice(0)) fn(m);
  }

  private post(msg: Msg) {
    if (this.sender) this.sender(msg);
    else this.outbox.push(msg);
  }

  private snapshot(): Msg {
    return {
      k: "state",
      history: format(this.history),
      spin: this.spin,
      turn: this.turn
        ? { m: format([this.turn.m]), dur: Math.max(0, this.turn.dur - this.turn.el), hold: Math.min(this.turn.hold, this.turn.dur + this.turn.hold - this.turn.el) }
        : null,
    };
  }

  // ---------- the leader's timeline ----------

  private scramble(n: number, more = false) {
    this.token++;
    clearTimeout(this.timer);
    // From wherever it is: a turn in progress finishes, the rest of a solve is dropped.
    const moves = randomScramble(n).map((m) => ({ m, dur: SCRAMBLE_TURN, hold: 0 }));
    if (more && this.phase === "scrambling") this.queue.push(...moves);
    else this.queue = moves;
    this.phase = "scrambling";
    this.startNext();
    this.requestFrame();
  }

  /** Leader: start the next queued turn (and tell the other monitors). */
  private startNext() {
    if (this.turn) return;
    const next = this.queue.shift();
    if (!next) return this.queueEmpty();
    this.turn = { ...next, el: 0 };
    if (this.leader) this.post({ k: "move", m: format([next.m]), dur: next.dur, hold: next.hold, spin: this.spin });
  }

  /** The last queued turn finished (called every idle frame too: only acts on a change). */
  private queueEmpty() {
    if (!this.leader) return;
    if (this.phase === "scrambling") {
      this.at = Date.now();
      this.phase = "waiting";
      this.schedule(SOLVE_WAIT);
    } else if (this.phase === "solving") {
      if (!isSolved(apply(solved(), this.history))) {
        // Shouldn't happen; if it does, work it out again.
        this.phase = "waiting";
        this.schedule(100);
        return;
      }
      this.phase = "solved";
      this.at = Date.now();
      this.history = [];
    }
  }

  /** Wake up later (timers drive the waits; nothing draws meanwhile if nothing moves). */
  private schedule(ms: number) {
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => this.tick(), Math.max(0, ms) + 10);
  }

  private tick() {
    if (!this.leader) return;
    const now = Date.now();
    if (this.phase === "waiting") {
      if (now - this.at < SOLVE_WAIT) return this.schedule(SOLVE_WAIT - (now - this.at));
      void this.startSolve();
    }
  }

  private async startSolve() {
    this.phase = "thinking";
    const token = ++this.token;
    let moves: Move[];
    try {
      moves = await solve(String(this.options.method), this.history);
    } catch (err) {
      console.warn("[substrate] cube solve failed", err);
      if (token === this.token) {
        this.phase = "waiting";
        this.schedule(1000);
      }
      return;
    }
    if (token !== this.token) return; // shaken meanwhile
    this.phase = "solving";
    const speed = Math.max(0.25, this.value("speed"));
    // One move per 1/speed seconds: the turn takes most of it, then a short rest.
    this.queue = moves.map((m) => {
      const beat = 1 / speed;
      const dur = Math.min(1.6, beat * 0.72) * (m.turns === 2 ? 1.3 : 1);
      return { m, dur, hold: Math.max(0.05, beat - dur) };
    });
    this.startNext();
    this.requestFrame();
  }

  // ---------- frames ----------

  get animated() {
    return !!this.turn || this.queue.length > 0 || this.value("spin") > 0 || motionOn(this.motion.glow) || (this.orbit?.busy ?? false) || this.dirty;
  }

  texture(gl: WebGL2RenderingContext, f: FrameInfo) {
    const v = this.view;
    if (!v || !this.tex || !this.orbit) return null;
    if (this.canvas.width !== f.width || this.canvas.height !== f.height) {
      this.canvas.width = f.width;
      this.canvas.height = f.height;
      v.setSize(f.width, f.height);
      this.dirty = true;
    }
    this.width = f.width;
    this.height = f.height;
    const dt = Math.min(0.1, Math.max(0, f.time - this.time));
    this.time = f.time;
    let moved = this.dirty;
    // Turns: the leader paces them; a follower that fell behind hurries to catch up.
    if (!this.turn) this.startNext();
    if (this.turn) {
      const hurry = !this.leader && this.queue.length > 1 ? 2.5 : 1;
      this.turn.el += dt * hurry;
      if (this.turn.el >= this.turn.dur + this.turn.hold) {
        v.bake(this.turn.m);
        this.history.push(this.turn.m);
        this.turn = null;
        // A follower forgets the moves once it's back to solved (the leader does in queueEmpty).
        if (!this.leader && !this.queue.length && isSolved(apply(solved(), this.history))) this.history = [];
        this.startNext();
      }
      moved = true;
    }
    const spin = (this.value("spin") * Math.PI) / 180;
    if (spin > 0) {
      this.spin += spin * dt;
      moved = true;
    }
    const cam = this.orbit.step(dt);
    if (this.orbit.busy) moved = true;
    if (moved) {
      const t = this.turn ? Math.min(1, this.turn.el / Math.max(0.03, this.turn.dur)) : 0;
      v.render({ ...cam, spin: this.spin, glow: this.value("glow"), turning: this.turn ? { move: this.turn.m, t } : null });
      uploadTexture(gl, this.tex, this.canvas, false);
      this.dirty = false;
    }
    return this.tex;
  }

  setPaused() {}

  dispose(gl: WebGL2RenderingContext) {
    clearTimeout(this.timer);
    this.token++;
    this.orbit?.dispose();
    this.view?.dispose();
    this.view = null;
    gl.deleteTexture(this.tex);
  }
}
