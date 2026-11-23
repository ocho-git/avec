// How the face crop frames a face. Pure, so it can be measured.
//
// It does not follow the face. It holds the picture exactly still while the face stays inside a zone around the
// middle, and only when the face has been outside it for a moment does it make one slow move, with its speed and
// acceleration capped, then holds again. This is how framing that reads as calm is done (Google's AutoFlip path
// solver, Apple's framing patent, Meet's "frame once"; docs/research/face-framing.md): the detector's noise never
// reaches a still picture, however it is filtered.
//
// Everything is in units of the crop's side c (source pixels). Size is compared and moved as a logarithm, so
// coming closer and going back are the same kind of change.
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


/** One detection: the face's box in camera pixels, the detector's confidence (0 to 1), and the eyes if given. */
export interface Seen {
  box: Box;
  score: number;
  eyes?: { left: { x: number; y: number }; right: { x: number; y: number } };
}

type Detection = {
  boundingBox?: { originX: number; originY: number; width: number; height: number };
  categories?: readonly { score: number }[];
  keypoints?: readonly { x: number; y: number }[];
};

/**
 * The face detector's output (MediaPipe's shape) as detections in camera pixels: boxes scaled by `k`; keypoints
 * (BlazeFace: right eye, left eye, nose, mouth, ears; 0 to 1 of the picture it looked at, `seen` in its pixels)
 * scaled the same way.
 */
export function seenFrom(detections: readonly Detection[], k = 1, seen?: { width: number; height: number }): Seen[] {
  const out: Seen[] = [];
  for (const d of detections) {
    const b = d.boundingBox;
    if (!b) continue;
    const one: Seen = { box: { x: b.originX * k, y: b.originY * k, width: b.width * k, height: b.height * k }, score: d.categories?.[0]?.score ?? 0 };
    const [r, l] = d.keypoints ?? [];
    if (r && l && seen) one.eyes = { right: { x: r.x * seen.width * k, y: r.y * seen.height * k }, left: { x: l.x * seen.width * k, y: l.y * seen.height * k } };
    out.push(one);
  }
  return out;
}

/** The median of the last `n` values given. */
export class Median {
  readonly n: number;
  #values: number[] = [];
  constructor(n = 5) {
    this.n = n;
  }
  reset(): void {
    this.#values = [];
  }
  add(v: number): number {
    this.#values.push(v);
    if (this.#values.length > this.n) this.#values.shift();
    const sorted = [...this.#values].sort((a, b) => a - b);
    const m = sorted.length >> 1;
    return sorted.length % 2 ? sorted[m]! : (sorted[m - 1]! + sorted[m]!) / 2;
  }
}

export interface FramingOptions {
  /** How much of the crop's width the face takes. */
  faceShare: number;
  /** Where the eyes sit, as a share of the crop's side below its centre (negative: above). */
  eyesAt: number;
  /** The still zone: the face's centre within this share of c of the crop's centre, and its size within this ratio. */
  holdZone: number;
  holdSize: number;
  /** How long the face must stay outside the zone before a move starts (ms). */
  leaveMs: number;
  /** The move: natural frequency (rad/s), speed cap (c per second), acceleration cap (c per second squared). */
  omega: number;
  maxSpeed: number;
  maxAccel: number;
  /** The same for size, in log units. */
  sizeOmega: number;
  maxSizeSpeed: number;
  maxSizeAccel: number;
  /** A move ends when within this share of c (and this in log size) and slower than `restSpeed` c per second. */
  arrive: number;
  arriveSize: number;
  restSpeed: number;
  /** Filtering what the detector says: a median over this many samples, then One Euro. */
  median: number;
  minCutoff: number;
  beta: number;
  /** A face unseen this long (ms) is gone: the picture stays where it is. */
  lostAfterMs: number;
  /** Choosing the face (see FacePicker). */
  keepScore: number;
  newScore: number;
  persist: number;
  /** Eye distance as a share of the face box's width, to turn eyes into a face size. */
  eyesToFace: number;
}

export const FRAMING: FramingOptions = {
  faceShare: 0.47,
  eyesAt: -0.08,
  holdZone: 0.12,
  holdSize: 1.18,
  leaveMs: 300,
  omega: 3,
  maxSpeed: 0.6,
  maxAccel: 1.5,
  sizeOmega: 2,
  maxSizeSpeed: 0.6,
  maxSizeAccel: 1.5,
  arrive: 0.03,
  arriveSize: 0.03,
  restSpeed: 0.02,
  median: 5,
  minCutoff: 0.4,
  beta: 0,
  lostAfterMs: 1200,
  keepScore: 0.3,
  newScore: 0.6,
  persist: 4,
  eyesToFace: 0.4,
};

/** One axis of the move: position and velocity. */
export interface Axis {
  x: number;
  v: number;
}

/**
 * One step of a critically damped controller toward `target`, with its speed and acceleration capped, and its speed
 * also kept low enough to stop at the target at that acceleration (so the cap never makes it overshoot). All in the
 * same units; `dt` in seconds.
 */
export function capStep(a: Axis, target: number, omega: number, maxSpeed: number, maxAccel: number, dt: number): Axis {
  if (dt <= 0) return a;
  const e = target - a.x;
  const want = omega * omega * e - 2 * omega * a.v;
  const acc = Math.max(-maxAccel, Math.min(maxAccel, want));
  let v = a.v + acc * dt;
  // No faster than can still stop in the distance left.
  const stop = Math.sqrt(2 * maxAccel * Math.abs(e));
  const cap = Math.min(maxSpeed, stop);
  if (Math.sign(v) === Math.sign(e)) v = Math.max(-cap, Math.min(cap, v));
  // Never slow down faster than the acceleration cap either.
  v = Math.max(a.v - maxAccel * dt, Math.min(a.v + maxAccel * dt, v));
  return { x: a.x + v * dt, v };
}

/**
 * The same for a point (the crop's centre): the caps apply to the length of the velocity and acceleration, so a
 * diagonal move is no faster than a straight one.
 */
export function capStep2(x: Axis, y: Axis, tx: number, ty: number, omega: number, maxSpeed: number, maxAccel: number, dt: number): [Axis, Axis] {
  if (dt <= 0) return [x, y];
  const ex = tx - x.x;
  const ey = ty - y.x;
  const len = (a: number, b: number) => Math.hypot(a, b);
  const clampLen = (a: number, b: number, max: number): [number, number] => {
    const l = len(a, b);
    return l > max && l > 0 ? [(a * max) / l, (b * max) / l] : [a, b];
  };
  const [ax, ay] = clampLen(omega * omega * ex - 2 * omega * x.v, omega * omega * ey - 2 * omega * y.v, maxAccel);
  let vx = x.v + ax * dt;
  let vy = y.v + ay * dt;
  // No faster than can still stop in the distance left (only while heading toward the target).
  const e = len(ex, ey);
  const cap = Math.min(maxSpeed, Math.sqrt(2 * maxAccel * e));
  if (vx * ex + vy * ey > 0) [vx, vy] = clampLen(vx, vy, cap);
  else [vx, vy] = clampLen(vx, vy, maxSpeed);
  // Never change velocity faster than the acceleration cap either.
  const [dx, dy] = clampLen(vx - x.v, vy - y.v, maxAccel * dt);
  vx = x.v + dx;
  vy = y.v + dy;
  return [{ x: x.x + vx * dt, v: vx }, { x: y.x + vy * dt, v: vy }];
}

/** Slows an axis to a stop at the acceleration cap. */
function brake(a: Axis, maxAccel: number, dt: number): Axis {
  const v = Math.sign(a.v) * Math.max(0, Math.abs(a.v) - maxAccel * dt);
  return { x: a.x + v * dt, v };
}

/** What the face asks for: the crop's centre and the log of its side, in source pixels. */
interface Want {
  x: number;
  y: number;
  s: number;
}

export type FramingState = 'hold' | 'move';

/**
 * Frames a face on a camera picture of `size`. Feed it each detection's faces (`seen`), and ask for the square to
 * draw every frame (`frame`). `follow` false keeps the picture still until `reframe`.
 */
export class FaceFollower {
  readonly size: { width: number; height: number };
  readonly options: FramingOptions;
  follow = true;
  #picker: FacePicker;
  #median = [new Median(), new Median(), new Median()];
  #euro: OneEuro[];
  #want: Want | null = null;
  #lastSeen = -Infinity;
  #outsideSince: number | null = null;
  #reframe = false;
  #state: FramingState = 'hold';
  #x: Axis;
  #y: Axis;
  #s: Axis;
  #t: number | null = null;

  constructor(size: { width: number; height: number }, options: Partial<FramingOptions> = {}) {
    this.size = size;
    this.options = { ...FRAMING, ...options };
    this.#picker = new FacePicker(this.options);
    this.#median = [0, 1, 2].map(() => new Median(this.options.median));
    this.#euro = [0, 1, 2].map(() => new OneEuro(this.options.minCutoff, this.options.beta));
    // Before any face: the centre square, never the whole room.
    const shortest = Math.min(size.width, size.height);
    this.#x = { x: size.width / 2, v: 0 };
    this.#y = { x: size.height / 2, v: 0 };
    this.#s = { x: Math.log(shortest * 0.7), v: 0 };
  }

  get state(): FramingState {
    return this.#state;
  }

  /** Recentre now: one move to where the face is, whatever the zone says. */
  reframe(): void {
    this.#reframe = true;
  }

  /** One detection's faces at `tMs` (in camera pixels; none found is an empty list). */
  seen(faces: readonly Seen[], tMs: number): void {
    const o = this.options;
    const gone = tMs - this.#lastSeen > o.lostAfterMs;
    if (gone) this.#picker.reset();
    const face = this.#picker.pick(faces);
    if (!face) return;
    if (gone) {
      for (const m of this.#median) m.reset();
      for (const e of this.#euro) e.reset();
    }
    const first = this.#want === null;
    this.#lastSeen = tMs;
    // The eyes where given: their midpoint and their distance are steadier than the box. Else the box.
    let ex: number;
    let ey: number;
    let face_: number;
    if (face.eyes) {
      ex = (face.eyes.left.x + face.eyes.right.x) / 2;
      ey = (face.eyes.left.y + face.eyes.right.y) / 2;
      face_ = Math.hypot(face.eyes.left.x - face.eyes.right.x, face.eyes.left.y - face.eyes.right.y) / o.eyesToFace;
    } else {
      ex = face.box.x + face.box.width / 2;
      ey = face.box.y + face.box.height * 0.35;
      face_ = face.box.width;
    }
    const c = Math.min(Math.min(this.size.width, this.size.height), face_ / o.faceShare);
    const raw = [ex, ey - o.eyesAt * c, Math.log(c)];
    const [x, y, s] = raw.map((v, i) => this.#euro[i]!.filter(this.#median[i]!.add(v), tMs)) as [number, number, number];
    this.#want = { x, y, s };
    // The very first face is framed with one move straight away.
    if (first) this.#reframe = true;
  }

  /** Whether a face was seen recently enough to be the one framed. */
  following(tMs: number): boolean {
    return tMs - this.#lastSeen <= this.options.lostAfterMs;
  }

  /** The target kept inside the picture: a target the crop cannot reach would keep it moving for ever. */
  #inside(w: Want): Want {
    const side = Math.min(Math.exp(w.s), this.size.width, this.size.height);
    const h = side / 2;
    return { x: Math.min(this.size.width - h, Math.max(h, w.x)), y: Math.min(this.size.height - h, Math.max(h, w.y)), s: Math.log(side) };
  }

  /** The square to draw at `tMs`. Fractional: never rounded. */
  frame(tMs: number): Box {
    const o = this.options;
    const dt = this.#t === null ? 0 : Math.min(0.1, Math.max(0, (tMs - this.#t) / 1000));
    this.#t = tMs;
    const want = this.#want && this.following(tMs) ? this.#inside(this.#want) : null;
    const c = Math.exp(this.#s.x);
    if (this.#state === 'hold') {
      if (want) {
        const off = Math.hypot(want.x - this.#x.x, want.y - this.#y.x) / c;
        const outside = off > o.holdZone || Math.abs(want.s - this.#s.x) > Math.log(o.holdSize);
        if (!outside) this.#outsideSince = null;
        else if (this.#outsideSince === null) this.#outsideSince = tMs;
        const left = this.follow && this.#outsideSince !== null && tMs - this.#outsideSince >= o.leaveMs;
        if (left || this.#reframe) this.#state = 'move';
      }
      this.#reframe = false;
    }
    if (this.#state === 'move') {
      if (want) {
        // Speeds in source pixels from the caps in units of the crop's side.
        [this.#x, this.#y] = capStep2(this.#x, this.#y, want.x, want.y, o.omega, o.maxSpeed * c, o.maxAccel * c, dt);
        this.#s = capStep(this.#s, want.s, o.sizeOmega, o.maxSizeSpeed, o.maxSizeAccel, dt);
        const near = Math.hypot(want.x - this.#x.x, want.y - this.#y.x) / c < o.arrive && Math.abs(want.s - this.#s.x) < o.arriveSize;
        const slow = Math.hypot(this.#x.v, this.#y.v) / c < o.restSpeed && Math.abs(this.#s.v) < o.restSpeed;
        if (near && slow) this.#rest();
      } else {
        // The face went away mid-move: come to rest where it is, within the acceleration cap.
        this.#x = brake(this.#x, o.maxAccel * c, dt);
        this.#y = brake(this.#y, o.maxAccel * c, dt);
        this.#s = brake(this.#s, o.maxSizeAccel, dt);
        if (Math.hypot(this.#x.v, this.#y.v) / c < o.restSpeed && Math.abs(this.#s.v) < o.restSpeed) this.#rest();
      }
    }
    const side = Math.min(Math.exp(this.#s.x), this.size.width, this.size.height);
    const x = Math.min(this.size.width - side, Math.max(0, this.#x.x - side / 2));
    const y = Math.min(this.size.height - side, Math.max(0, this.#y.x - side / 2));
    return { x, y, width: side, height: side };
  }

  #rest(): void {
    this.#x = { x: this.#x.x, v: 0 };
    this.#y = { x: this.#y.x, v: 0 };
    this.#s = { x: this.#s.x, v: 0 };
    this.#state = 'hold';
    this.#outsideSince = null;
  }

  /** Velocities in camera pixels per second (centre x, centre y) and log units per second (size): for measuring. */
  get velocity(): { x: number; y: number; side: number } {
    return { x: this.#x.v, y: this.#y.v, side: this.#s.v };
  }
}

const centreOf = (b: Box) => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });
const sizeOf = (b: Box) => Math.max(b.width, b.height);

/**
 * Which detection is the face to follow, if any. The face being followed wins whenever it is seen near where it
 * was, even at a low score; a face elsewhere (a lamp, a poster, someone behind) must score well, hold for
 * `persist` detections in a row, and score at least as well as the face it would replace.
 */
export class FacePicker {
  readonly options: Pick<FramingOptions, 'keepScore' | 'newScore' | 'persist'>;
  #tracked: Seen | null = null;
  #challenger: { box: Box; count: number } | null = null;
  constructor(options: Pick<FramingOptions, 'keepScore' | 'newScore' | 'persist'>) {
    this.options = options;
  }
  /** Forget the face (it has been gone too long). */
  reset(): void {
    this.#tracked = null;
    this.#challenger = null;
  }
  pick(faces: readonly Seen[]): Seen | null {
    const valid = faces.filter((f) => f.box.width > 0 && f.box.height > 0);
    const tracked = this.#tracked;
    if (!tracked) {
      const best = valid.filter((f) => f.score >= this.options.newScore).sort((a, b) => b.score - a.score)[0];
      if (best) this.#tracked = best;
      return best ?? null;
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
      this.#tracked = { ...near, score: tracked.score + (near.score - tracked.score) * 0.3 };
      return near;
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
      this.#tracked = other;
      this.#challenger = null;
      return other;
    }
    return null;
  }
}

