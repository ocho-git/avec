import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FaceFollower, OneEuro, fitSquare, seenFrom, springStep, type Seen } from '../src/model/facefollow.ts';

const video = { width: 640, height: 480 };
const faceAt = (cx: number, cy: number, w = 120, jitter = 0) => ({ x: cx - w / 2 + jitter, y: cy - w * 0.42 + jitter, width: w + jitter, height: w });

/** Runs the follower at 30 frames a second with a detection every other frame; returns the centre x per frame. */
type Box = ReturnType<typeof faceAt>;
function run(f: FaceFollower, seconds: number, face: (t: number) => Box | Seen[], start = 0) {
  const xs: number[] = [];
  const sides: number[] = [];
  for (let i = 0; i < seconds * 30; i++) {
    const t = start + (i * 1000) / 30;
    if (i % 2 === 0) {
      const seen = face(t);
      f.seen(Array.isArray(seen) ? seen : [{ box: seen, score: 0.9 }], t);
    }
    const b = f.frame(t);
    xs.push(b.x + b.width / 2);
    sides.push(b.width);
  }
  return { xs, sides };
}

test('a still face with detector jitter gives a crop that comes to rest exactly', () => {
  const f = new FaceFollower(video);
  let seed = 1;
  const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 4; // ±2 px
  const { xs, sides } = run(f, 6, () => faceAt(300, 220, 120, noise()));
  const tail = xs.slice(-60);
  assert.ok(tail.every((x) => x === tail[0]), 'centre still');
  assert.ok(sides.slice(-60).every((s) => s === sides.at(-1)), 'size still');
  assert.deepEqual(f.velocity, { x: 0, y: 0, side: 0 });
});

test('a face moving side to side is followed with a continuous velocity', () => {
  const f = new FaceFollower(video);
  run(f, 2, () => faceAt(320, 220));
  const { xs } = run(f, 6, (t) => faceAt(320 + 120 * Math.sin((t / 1000) * Math.PI * 0.5), 220), 2000);
  const v = xs.slice(1).map((x, i) => (x - xs[i]!) * 30);
  const dv = v.slice(1).map((a, i) => Math.abs(a - v[i]!));
  // A real move: speeds up to ~190 px/s; frame-to-frame change in speed stays small (no steps).
  assert.ok(Math.max(...v.map(Math.abs)) > 100);
  assert.ok(Math.max(...dv) < 25, `max change in speed per frame ${Math.max(...dv).toFixed(1)} px/s`);
});

test('a step in the face settles in well under a second, without overshoot', () => {
  const f = new FaceFollower(video);
  run(f, 2, () => faceAt(250, 220));
  const { xs } = run(f, 2, () => faceAt(390, 220), 2000);
  const within = xs.findIndex((x) => Math.abs(x - xs.at(-1)!) < 7) / 30;
  assert.ok(within > 0.3 && within < 0.9, `settled in ${within.toFixed(2)} s`);
  assert.ok(Math.max(...xs) <= xs.at(-1)! + 0.01, 'no overshoot');
});

test('size follows only a real change in distance', () => {
  const f = new FaceFollower(video);
  run(f, 3, () => faceAt(320, 220, 120));
  const small = run(f, 3, () => faceAt(320, 220, 128), 3000).sides; // ~7%: ignored
  assert.equal(small.at(-1), small[0]);
  const big = run(f, 4, () => faceAt(320, 240, 160), 6000).sides; // ~33%: followed
  assert.ok(Math.abs(big.at(-1)! - 160 * 1.9) < 2, `side ${big.at(-1)}`);
});

test('a face that goes away leaves the crop where it was', () => {
  const f = new FaceFollower(video);
  run(f, 4, () => faceAt(200, 200));
  const before = f.frame(4000);
  run(f, 5, () => [], 4000);
  assert.deepEqual(f.frame(9000), before);
});

const centre = (b: { x: number; y: number; width: number }) => ({ x: b.x + b.width / 2, y: b.y + b.width / 2 });

test('a lamp, and the face dipping to a low score: the crop stays on the face', () => {
  const f = new FaceFollower(video);
  run(f, 2, () => faceAt(420, 240));
  // As in Jip's clip: the face at 0.3 to 0.4 for a while, a lamp found beside it at 0.2 to 0.3.
  run(f, 3, (t) => [{ box: faceAt(420, 240), score: 0.32 + 0.08 * Math.sin(t) }, { box: faceAt(260, 150, 180), score: 0.28 }], 2000);
  const c = centre(f.frame(5000));
  assert.ok(Math.abs(c.x - 420) < 6, `x ${c.x.toFixed(0)}`);
});

test('a face elsewhere takes over only after holding several detections, and never from a stronger face', () => {
  const f = new FaceFollower(video);
  run(f, 2, () => faceAt(420, 240));
  // One stray strong detection elsewhere, the face missing that moment: nothing moves.
  f.seen([{ box: faceAt(180, 240), score: 0.95 }], 2010);
  run(f, 1, () => faceAt(420, 240), 2040);
  assert.ok(Math.abs(centre(f.frame(3040)).x - 420) < 6);
  // A weaker face elsewhere for a long time while ours is still seen: ignored.
  run(f, 3, () => [{ box: faceAt(420, 240), score: 0.9 }, { box: faceAt(180, 240), score: 0.7 }], 3100);
  assert.ok(Math.abs(centre(f.frame(6100)).x - 420) < 6);
  // Ours gone, a strong face elsewhere held for a while: followed.
  run(f, 3, () => [{ box: faceAt(180, 240), score: 0.95 }], 6200);
  assert.ok(Math.abs(centre(f.frame(9200)).x - 180) < 6);
});

test('a face low in the picture stays inside the round bubble', () => {
  const f = new FaceFollower(video);
  // Sitting low and close: the face's box near the bottom edge.
  const low = { x: 270, y: 330, width: 130, height: 130 };
  run(f, 3, () => low);
  const b = f.frame(3000);
  const c = centre(b);
  const face = { x: low.x + 65, y: low.y + 65, r: 130 * 0.62 };
  assert.ok(Math.hypot(c.x - face.x, c.y - face.y) + face.r <= b.width / 2 + 1, `face out by ${(Math.hypot(c.x - face.x, c.y - face.y) + face.r - b.width / 2).toFixed(1)} px`);
  assert.ok(b.y + b.width <= 480 && b.y >= 0);
  // fitSquare alone: in the middle nothing changes; in a corner the square gets smaller.
  assert.deepEqual(fitSquare({ cx: 320, cy: 240, side: 200 }, { x: 320, y: 250, r: 60 }, video), { cx: 320, cy: 240, side: 200 });
  assert.ok(fitSquare({ cx: 600, cy: 450, side: 300 }, { x: 600, y: 455, r: 60 }, video).side < 300);
});

test('detections from the detector become boxes with scores', () => {
  const seen = seenFrom([{ boundingBox: { originX: 10, originY: 20, width: 30, height: 40 }, categories: [{ score: 0.8 }] }, {}], 2);
  assert.deepEqual(seen, [{ box: { x: 20, y: 40, width: 60, height: 80 }, score: 0.8 }]);
});

test('one euro is calm on a still value and keeps up with a moving one', () => {
  const e = new OneEuro(0.6, 0.02);
  let last = 0;
  for (let i = 0; i < 60; i++) last = e.filter(100 + (i % 2 ? 2 : -2), i * 40);
  assert.ok(Math.abs(last - 100) < 1);
  for (let i = 60; i < 120; i++) last = e.filter(100 + (i - 60) * 10, i * 40);
  assert.ok(590 - last < 60);
});

test('spring lands exactly and keeps velocity across a target change', () => {
  let s = { value: 0, velocity: 0 };
  for (let i = 0; i < 10; i++) s = springStep(s, 100, 0.28, 1 / 30);
  const v = s.velocity;
  s = springStep(s, 50, 0.28, 1 / 30);
  assert.ok(Math.abs(s.velocity - v) < Math.abs(v), 'velocity carries over');
  for (let i = 0; i < 200; i++) s = springStep(s, 50, 0.28, 1 / 30);
  assert.deepEqual(s, { value: 50, velocity: 0 });
});
