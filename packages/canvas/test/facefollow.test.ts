import { test } from 'node:test';
import assert from 'node:assert/strict';
import { capStep, FaceFollower, FRAMING, Median, OneEuro, seenFrom, type Seen } from '../src/model/facefollow.ts';

const video = { width: 1280, height: 720 };
/** A face of box width `w` whose eyes are at (x, y). */
const faceAt = (x: number, y: number, w = 160): Seen => ({
  box: { x: x - w / 2, y: y - w * 0.35, width: w, height: w },
  score: 0.9,
  eyes: { right: { x: x - w * 0.2, y }, left: { x: x + w * 0.2, y } },
});
const noisy = (f: Seen, n: () => number): Seen => ({
  ...f,
  box: { ...f.box, x: f.box.x + n(), y: f.box.y + n(), width: f.box.width + n() },
  eyes: f.eyes && { right: { x: f.eyes.right.x + n(), y: f.eyes.right.y + n() }, left: { x: f.eyes.left.x + n(), y: f.eyes.left.y + n() } },
});
const rng = (seed = 7, amp = 4) => () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 2 * amp;

interface Sample {
  t: number;
  cx: number;
  cy: number;
  side: number;
  state: string;
  vx: number;
  vy: number;
}
/** 30 frames a second, a detection on every frame, from `start` ms for `seconds`. */
function run(f: FaceFollower, seconds: number, face: (t: number) => Seen[] | Seen, start = 0): Sample[] {
  const out: Sample[] = [];
  for (let i = 0; i < seconds * 30; i++) {
    const t = start + (i * 1000) / 30;
    const seen = face(t);
    f.seen(Array.isArray(seen) ? seen : [seen], t);
    const b = f.frame(t);
    out.push({ t, cx: b.x + b.width / 2, cy: b.y + b.height / 2, side: b.width, state: f.state, vx: f.velocity.x, vy: f.velocity.y });
  }
  return out;
}
const moves = (s: Sample[]) => s.filter((x, i) => x.state === 'move' && s[i - 1]?.state !== 'move').length;
/** Peak speed and acceleration of the centre, in units of the crop's side. */
function peaks(s: Sample[]) {
  let speed = 0;
  let accel = 0;
  for (let i = 1; i < s.length; i++) {
    const dt = (s[i]!.t - s[i - 1]!.t) / 1000;
    const c = s[i]!.side;
    speed = Math.max(speed, Math.hypot(s[i]!.vx, s[i]!.vy) / c);
    accel = Math.max(accel, Math.hypot(s[i]!.vx - s[i - 1]!.vx, s[i]!.vy - s[i - 1]!.vy) / dt / c);
  }
  return { speed, accel };
}

test('a still face with 4 px of detector noise: after framing it once, the crop does not move at all for 30 s', () => {
  const f = new FaceFollower(video);
  const n = rng(3, 4);
  run(f, 3, () => noisy(faceAt(600, 330), n));
  const s = run(f, 30, () => noisy(faceAt(600, 330), n), 3000);
  assert.equal(moves(s), 0);
  assert.ok(s.every((x) => x.cx === s[0]!.cx && x.cy === s[0]!.cy && x.side === s[0]!.side), 'bit for bit still');
});

test('the face takes about half the crop’s width, eyes a little above the middle', () => {
  const f = new FaceFollower(video);
  const s = run(f, 4, () => faceAt(600, 330));
  const last = s.at(-1)!;
  assert.ok(Math.abs(160 / last.side - FRAMING.faceShare) < 0.03, `face share ${(160 / last.side).toFixed(2)}`);
  assert.ok(last.cy > 330, 'centre below the eyes');
});

test('a step: one move, capped speed and acceleration, no overshoot, then exactly still', () => {
  const f = new FaceFollower(video);
  run(f, 4, () => faceAt(500, 330));
  const s = run(f, 6, () => faceAt(700, 330), 4000);
  assert.equal(moves(s), 1);
  const p = peaks(s);
  assert.ok(p.speed <= FRAMING.maxSpeed + 1e-9, `speed ${p.speed.toFixed(3)} c/s`);
  assert.ok(p.accel <= FRAMING.maxAccel * 1.001, `accel ${p.accel.toFixed(3)} c/s²`);
  const xs = s.map((x) => x.cx);
  assert.ok(xs.every((x, i) => i === 0 || x >= xs[i - 1]! - 1e-9), 'never back: no overshoot');
  const tail = s.slice(-30);
  assert.ok(tail.every((x) => x.state === 'hold' && x.cx === tail[0]!.cx && x.vx === 0));
  // Waits 300 ms before it moves.
  const startedAt = s.find((x) => x.state === 'move')!.t - 4000;
  assert.ok(startedAt >= 290 && startedAt < 600, `started after ${startedAt.toFixed(0)} ms`);
});

test('a diagonal step is no faster than a straight one', () => {
  const f = new FaceFollower(video);
  run(f, 4, () => faceAt(500, 300));
  const s = run(f, 6, () => faceAt(700, 450), 4000);
  assert.equal(moves(s), 1);
  const p = peaks(s);
  assert.ok(p.speed <= FRAMING.maxSpeed * 1.001 && p.accel <= FRAMING.maxAccel * 1.001, `${p.speed.toFixed(3)} c/s, ${p.accel.toFixed(3)} c/s²`);
});

test('a slow drift: still while inside the zone, then one move, then still', () => {
  const f = new FaceFollower(video);
  run(f, 4, () => faceAt(500, 330));
  // 40 px a second for 4 s, then stays.
  const s = run(f, 10, (t) => faceAt(500 + Math.min(160, ((t - 4000) / 1000) * 40), 330), 4000);
  assert.equal(moves(s), 1);
  const first = s.findIndex((x) => x.state === 'move');
  assert.ok(s.slice(0, first).every((x) => x.cx === s[0]!.cx), 'exactly still before the move');
  const p = peaks(s);
  assert.ok(p.speed <= FRAMING.maxSpeed + 1e-9 && p.accel <= FRAMING.maxAccel * 1.001);
  const tail = s.slice(-20);
  assert.ok(tail.every((x) => x.cx === tail[0]!.cx));
});

test('small changes in distance are held; a real one is followed', () => {
  const f = new FaceFollower(video);
  run(f, 4, () => faceAt(600, 330, 160));
  assert.equal(moves(run(f, 4, () => faceAt(600, 330, 180), 4000)), 0, '12% larger: held');
  const s = run(f, 6, () => faceAt(600, 330, 220), 8000);
  assert.equal(moves(s), 1, '38% larger: one move');
  assert.ok(Math.abs(220 / s.at(-1)!.side - FRAMING.faceShare) < 0.03);
});

test('keep still: the face leaving the zone moves nothing until Reframe', () => {
  const f = new FaceFollower(video);
  run(f, 4, () => faceAt(500, 330));
  f.follow = false;
  assert.equal(moves(run(f, 4, () => faceAt(750, 330), 4000)), 0);
  f.reframe();
  const s = run(f, 5, () => faceAt(750, 330), 8000);
  assert.equal(moves(s), 1);
  assert.ok(Math.abs(s.at(-1)!.cx - 750) < 0.05 * s.at(-1)!.side);
});

test('the face going away leaves the picture where it is', () => {
  const f = new FaceFollower(video);
  run(f, 4, () => faceAt(500, 330));
  const before = f.frame(4000);
  const s = run(f, 5, () => [], 4033);
  assert.ok(s.every((x) => x.cx === before.x + before.width / 2));
});

test('a lamp beside the face, and the face dipping in score: nothing moves', () => {
  const f = new FaceFollower(video);
  run(f, 4, () => faceAt(600, 330));
  const lamp: Seen = { box: { x: 200, y: 100, width: 200, height: 200 }, score: 0.28 };
  const s = run(f, 5, (t) => [{ ...faceAt(600, 330), score: 0.32 + 0.08 * Math.sin(t) }, lamp], 4000);
  assert.equal(moves(s), 0);
  const strong: Seen = { ...faceAt(250, 330), score: 0.95 };
  // One strong stray detection elsewhere, with the face missing that moment: still nothing.
  f.seen([strong], 9000);
  assert.equal(moves(run(f, 2, () => faceAt(600, 330), 9033)), 0);
});

test('the controller: caps hold, it never overshoots, and it lands', () => {
  let a = { x: 0, v: 0 };
  let vmax = 0;
  let amax = 0;
  for (let i = 0; i < 300; i++) {
    const b = capStep(a, 100, 3, 50, 120, 1 / 60);
    vmax = Math.max(vmax, Math.abs(b.v));
    amax = Math.max(amax, Math.abs(b.v - a.v) * 60);
    assert.ok(b.x <= 100 + 1e-9);
    a = b;
  }
  assert.ok(vmax <= 50 + 1e-9 && amax <= 120 + 1e-6);
  assert.ok(Math.abs(a.x - 100) < 0.5);
});

test('detections become boxes, scores and eyes in camera pixels', () => {
  const [s] = seenFrom([{ boundingBox: { originX: 10, originY: 20, width: 30, height: 40 }, categories: [{ score: 0.8 }], keypoints: [{ x: 0.25, y: 0.5 }, { x: 0.5, y: 0.5 }] }], 2, { width: 320, height: 180 });
  assert.deepEqual(s, { box: { x: 20, y: 40, width: 60, height: 80 }, score: 0.8, eyes: { right: { x: 160, y: 180 }, left: { x: 320, y: 180 } } });
});

test('median and one euro', () => {
  const m = new Median(5);
  assert.deepEqual([1, 9, 2, 8, 3].map((v) => m.add(v)), [1, 5, 2, 5, 3]);
  const e = new OneEuro(0.4, 0);
  let last = 0;
  for (let i = 0; i < 100; i++) last = e.filter(100 + (i % 2 ? 4 : -4), i * 33);
  assert.ok(Math.abs(last - 100) < 0.5);
});
