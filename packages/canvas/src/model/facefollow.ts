// How the face crop follows a face. Pure, so it can be measured: the detector's boxes are filtered (One Euro: calm
// when the face is still, quick when it moves), and the square shown is a critically damped spring toward that,
// keeping its velocity between frames, so it never starts, stops or turns with a jump.
import type { Box } from './huddle.ts';

/**
 * One Euro filter (Casiez, Roussel, Vogel 2012). A low pass whose cutoff rises with speed: `minCutoff` (Hz) is how
 * calm a still value is, `beta` how quickly it opens up when the value moves.
 */
export class OneEuro {
  minCutoff: number;
  beta: number;
  dCutoff: number;
  #x: number | null = null;
  #dx = 0;
  #t = 0;
  constructor(minCutoff: number, beta: number, dCutoff = 1) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
  }
  get value(): number | null {
    return this.#x;
  }
  reset(): void {
    this.#x = null;
    this.#dx = 0;
  }
  /** `tMs` in milliseconds. */
  filter(x: number, tMs: number): number {
    if (this.#x === null) {
      this.#x = x;
      this.#t = tMs;
      return x;
    }
    const dt = Math.max(1e-3, (tMs - this.#t) / 1000);
    this.#t = tMs;
    const a = (cutoff: number) => 1 / (1 + 1 / (2 * Math.PI * cutoff * dt));
    const dx = (x - this.#x) / dt;
    this.#dx += a(this.dCutoff) * (dx - this.#dx);
    const cutoff = this.minCutoff + this.beta * Math.abs(this.#dx);
    this.#x += a(cutoff) * (x - this.#x);
    return this.#x;
  }
}

export interface Spring {
  value: number;
  velocity: number;
}

/**
 * One step of a critically damped spring toward `target` (the form game engines call SmoothDamp). `smoothTime` in
 * seconds: about 2.4 of them to come within 5%. Velocity carries over, so a target that jumps still gives a smooth
 * path; once within a hair of a still target it lands exactly, with velocity exactly zero.
 */
export function springStep(s: Spring, target: number, smoothTime: number, dt: number): Spring {
  if (dt <= 0) return s;
  const omega = 2 / Math.max(1e-3, smoothTime);
  const x = omega * dt;
  const decay = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
  const change = s.value - target;
  const temp = (s.velocity + omega * change) * dt;
  const velocity = (s.velocity - omega * temp) * decay;
  const value = target + (change + temp) * decay;
  if (Math.abs(value - target) < 0.02 && Math.abs(velocity) < 0.5) return { value: target, velocity: 0 };
  return { value, velocity };
}

export interface FollowOptions {
  /** Seconds for the spring on position and on size; size slower, so the zoom never breathes. */
  moveTime: number;
  sizeTime: number;
  /** A face unseen this long (ms) is no longer being followed (the crop holds where it was). */
  lostAfterMs: number;
  /** Soft dead band on the centre, as a share of the square's side: the target slides, never steps. */
  band: number;
  /** The size follows only a change larger than this share. */
  sizeStep: number;
  /** Lowest score for the face being followed, seen near where it was. */
  keepScore: number;
  /** Lowest score for a face anywhere else (or the first one). */
  newScore: number;
  /** Detections in a row a face elsewhere must hold before the crop goes to it. */
  persist: number;
}

const DEFAULTS: FollowOptions = { moveTime: 0.28, sizeTime: 0.4, lostAfterMs: 1200, band: 0.025, sizeStep: 0.12, keepScore: 0.3, newScore: 0.6, persist: 4 };

/** One detection: the face's box in camera pixels, and the detector's confidence (0 to 1). */
export interface Seen {
  box: Box;
  score: number;
}

/** What the crop wants: the centre and side of a square on the camera picture, and the face it must keep in. */
interface Aim {
  cx: number;
  cy: number;
  side: number;
  /** The face as a disc (centre and radius), which must stay inside the round bubble. */
  face: { x: number; y: number; r: number } | null;
}

/** The face detector's output (MediaPipe's shape) as detections in camera pixels, scaled by `k`. */
export function seenFrom(detections: readonly { boundingBox?: { originX: number; originY: number; width: number; height: number }; categories?: readonly { score: number }[] }[], k = 1): Seen[] {
  const out: Seen[] = [];
  for (const d of detections) {
    const b = d.boundingBox;
    if (b) out.push({ box: { x: b.originX * k, y: b.originY * k, width: b.width * k, height: b.height * k }, score: d.categories?.[0]?.score ?? 0 });
  }
  return out;
}

const centreOf = (b: Box) => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });
const sizeOf = (b: Box) => Math.max(b.width, b.height);

/**
 * Which detection is the face to follow, if any. The face being followed wins whenever it is seen near where it
 * was, even at a low score; a face elsewhere (a lamp, a poster, someone behind) must score well, hold for
 * `persist` detections in a row, and score at least as well as the face it would replace.
 */
export class FacePicker {
  readonly options: Pick<FollowOptions, 'keepScore' | 'newScore' | 'persist'>;
  #tracked: { box: Box; score: number } | null = null;
  #challenger: { box: Box; count: number } | null = null;
  constructor(options: Pick<FollowOptions, 'keepScore' | 'newScore' | 'persist'>) {
    this.options = options;
  }
  /** Forget the face (it has been gone too long). */
  reset(): void {
    this.#tracked = null;
    this.#challenger = null;
  }
  pick(faces: readonly Seen[]): Box | null {
    const valid = faces.filter((f) => f.box.width > 0 && f.box.height > 0);
    const tracked = this.#tracked;
    if (!tracked) {
      const best = valid.filter((f) => f.score >= this.options.newScore).sort((a, b) => b.score - a.score)[0];
      if (best) this.#tracked = { box: best.box, score: best.score };
      return best?.box ?? null;
    }
    const at = centreOf(tracked.box);
    const reach = sizeOf(tracked.box) * 0.75;
    const near = valid
      .filter((f) => f.score >= this.options.keepScore)
      .map((f) => ({ f, d: Math.hypot(centreOf(f.box).x - at.x, centreOf(f.box).y - at.y) }))
      .filter(({ d }) => d <= reach)
      .sort((a, b) => a.d - b.d)[0]?.f;
    if (near) {
      this.#challenger = null;
      this.#tracked = { box: near.box, score: tracked.score + (near.score - tracked.score) * 0.3 };
      return near.box;
    }
    const other = valid.filter((f) => f.score >= this.options.newScore).sort((a, b) => b.score - a.score)[0];
    if (!other) {
      this.#challenger = null;
      return null;
    }
    const c = this.#challenger;
    const same = c && Math.hypot(centreOf(other.box).x - centreOf(c.box).x, centreOf(other.box).y - centreOf(c.box).y) <= sizeOf(c.box) * 0.75;
    this.#challenger = { box: other.box, count: same ? c!.count + 1 : 1 };
    if (this.#challenger.count >= this.options.persist && other.score >= tracked.score) {
      this.#tracked = { box: other.box, score: other.score };
      this.#challenger = null;
      return other.box;
    }
    return null;
  }
}

/**
 * The square kept inside the picture, and the face kept inside the round bubble: near an edge the square cannot
 * centre on the face, so it gets smaller (down to 60%) until the face's disc fits in the circle.
 */
export function fitSquare(want: { cx: number; cy: number; side: number }, face: Aim['face'], size: { width: number; height: number }): { cx: number; cy: number; side: number } {
  const place = (side: number) => {
    const s = Math.min(side, size.width, size.height);
    const h = s / 2;
    return { cx: Math.min(size.width - h, Math.max(h, want.cx)), cy: Math.min(size.height - h, Math.max(h, want.cy)), side: s };
  };
  const first = place(want.side);
  if (!face) return first;
  const over = (a: { cx: number; cy: number; side: number }) => Math.hypot(a.cx - face.x, a.cy - face.y) + face.r - a.side / 2;
  let best = first;
  let least = over(first);
  for (let k = 1; least > 0 && k <= 12; k++) {
    const a = place(first.side * (1 - (0.4 * k) / 12));
    const o = over(a);
    if (o < least) {
      best = a;
      least = o;
    }
  }
  return best;
}

/**
 * Follows a face on a camera picture of `size`. Feed it each detection's faces (`seen`) as they come, and ask
 * for the square to draw every frame (`frame`). A face that goes away leaves the crop where it was: the middle of
 * the picture is often only a ceiling or a lamp.
 */
export class FaceFollower {
  readonly size: { width: number; height: number };
  readonly options: FollowOptions;
  #picker: FacePicker;
  #fx = new OneEuro(0.4, 0.02);
  #fy = new OneEuro(0.4, 0.02);
  // Size is filtered much harder: the detector's box breathes, and ×1.9 makes that a visible zoom.
  #fs = new OneEuro(0.25, 0.004);
  #aim: Aim;
  #lastSeen = -Infinity;
  #resizeUntil = -Infinity;
  #x: Spring;
  #y: Spring;
  #s: Spring;
  #t: number | null = null;

  constructor(size: { width: number; height: number }, options: Partial<FollowOptions> = {}) {
    this.size = size;
    this.options = { ...DEFAULTS, ...options };
    this.#picker = new FacePicker(this.options);
    // Before any face: the centre square, never the whole room.
    const shortest = Math.min(size.width, size.height);
    this.#aim = { cx: size.width / 2, cy: size.height / 2, side: shortest * 0.7, face: null };
    this.#x = { value: this.#aim.cx, velocity: 0 };
    this.#y = { value: this.#aim.cy, velocity: 0 };
    this.#s = { value: this.#aim.side, velocity: 0 };
  }

  /** One detection's faces at `tMs` (in camera pixels; none found is an empty list). */
  seen(faces: readonly Seen[], tMs: number): void {
    const lost = !this.following(tMs);
    if (lost) this.#picker.reset();
    const face = this.#picker.pick(faces);
    if (!face) return;
    const shortest = Math.min(this.size.width, this.size.height);
    const firstSight = lost || this.#aim.face === null;
    if (firstSight) {
      this.#fx.reset();
      this.#fy.reset();
      this.#fs.reset();
    }
    this.#lastSeen = tMs;
    const faceSize = this.#fs.filter(Math.max(face.width, face.height), tMs);
    const side = Math.min(shortest, faceSize * 1.9);
    const fx = this.#fx.filter(face.x + face.width / 2, tMs);
    const fy = this.#fy.filter(face.y + face.height / 2, tMs);
    // The square's centre a little above the box's middle: the box sits low on the face.
    const cx = fx;
    const cy = fy - faceSize * 0.08;
    const disc = { x: fx, y: fy, r: faceSize * 0.62 };
    const aim = this.#aim;
    if (firstSight) {
      this.#aim = { cx, cy, side, face: disc };
      return;
    }
    // Position: a soft dead band, so a still face is still, and a moving one is followed without a step.
    const band = aim.side * this.options.band;
    const slide = (a: number, b: number) => b - Math.max(-band, Math.min(band, b - a));
    // Size: only a real change in distance, followed for a moment so it lands on the new size rather than short of
    // it; the spring carries it over slowly.
    if (Math.abs(side - aim.side) > aim.side * this.options.sizeStep) this.#resizeUntil = tMs + 1500;
    const resize = tMs < this.#resizeUntil;
    const ax = slide(aim.cx, cx);
    const ay = slide(aim.cy, cy);
    // The disc moves with the aim, so it too is still while the face is.
    const r = resize ? disc.r : (aim.face?.r ?? disc.r);
    this.#aim = { cx: ax, cy: ay, side: resize ? side : aim.side, face: { x: ax, y: ay + (r * 0.08) / 0.62, r } };
  }

  /** Whether a face was seen recently enough to be the one followed. */
  following(tMs: number): boolean {
    return tMs - this.#lastSeen <= this.options.lostAfterMs;
  }

  /** The square to draw at `tMs`: inside the picture, with the face inside the circle. */
  frame(tMs: number): Box {
    const dt = this.#t === null ? 0 : Math.min(0.1, Math.max(0, (tMs - this.#t) / 1000));
    this.#t = tMs;
    // The aim itself fitted, so the spring never pushes against an edge and stops with a jolt.
    const aim = fitSquare(this.#aim, this.#aim.face, this.size);
    this.#x = springStep(this.#x, aim.cx, this.options.moveTime, dt);
    this.#y = springStep(this.#y, aim.cy, this.options.moveTime, dt);
    this.#s = springStep(this.#s, aim.side, this.options.sizeTime, dt);
    const side = Math.min(this.#s.value, this.size.width, this.size.height);
    const x = Math.min(this.size.width - side, Math.max(0, this.#x.value - side / 2));
    const y = Math.min(this.size.height - side, Math.max(0, this.#y.value - side / 2));
    return { x, y, width: side, height: side };
  }

  /** Velocities in camera pixels per second (centre x, centre y, side): for measuring. */
  get velocity(): { x: number; y: number; side: number } {
    return { x: this.#x.velocity, y: this.#y.velocity, side: this.#s.velocity };
  }
}
