import assert from 'node:assert/strict';
import { test } from 'node:test';
import { faceSquare, smoothBox, speakingNow } from '../src/model/huddle.ts';

const video = { width: 640, height: 480 };

test('the square sent is around the face, inside the picture; without a face, the centre', () => {
  const face = { x: 280, y: 160, width: 100, height: 120 };
  const sq = faceSquare(face, video);
  assert.equal(sq.width, sq.height);
  assert.ok(sq.x <= face.x && sq.x + sq.width >= face.x + face.width, 'the face fits across');
  assert.ok(sq.y <= face.y && sq.y + sq.height >= face.y + face.height * 0.9, 'and down');
  assert.ok(sq.width < video.height, 'never the whole room');
  // At the edge: kept inside the picture.
  const edge = faceSquare({ x: 600, y: 440, width: 60, height: 60 }, video);
  assert.ok(edge.x + edge.width <= 640 && edge.y + edge.height <= 480 && edge.x >= 0 && edge.y >= 0);
  // No face: a centred square, smaller than the picture.
  assert.deepEqual(faceSquare(null, video), { x: 152, y: 72, width: 336, height: 336 });
});

test('the face box drifts toward each detection, and follows a jump at once', () => {
  const a = { x: 100, y: 100, width: 100, height: 100 };
  const b = smoothBox(a, { x: 120, y: 100, width: 100, height: 100 });
  assert.ok(b.x > 100 && b.x < 120);
  assert.deepEqual(smoothBox(a, { x: 500, y: 300, width: 80, height: 80 }), { x: 500, y: 300, width: 80, height: 80 });
  assert.deepEqual(smoothBox(null, a), a);
});

test('who is speaking holds a moment after the last word', () => {
  const last = new Map([['p_anna', 1000], ['p_bo', 100]]);
  assert.deepEqual([...speakingNow(last, 1500)], ['p_anna']);
  assert.deepEqual([...speakingNow(last, 2500)], []);
});

test('speaking follows a voice\'s level: on at once, off a moment after it goes quiet', async () => {
  const { rms, voiceStep } = await import('../src/model/huddle.ts');
  assert.equal(rms([0.5, -0.5, 0.5, -0.5]), 0.5);
  assert.equal(rms([]), 0);
  let v = { speaking: false, lastLoud: 0 };
  v = voiceStep(v, 0.01, 0);
  assert.equal(v.speaking, false, 'room noise');
  v = voiceStep(v, 0.08, 70);
  assert.equal(v.speaking, true, 'a word');
  v = voiceStep(v, 0.005, 200);
  assert.equal(v.speaking, true, 'a pause between words keeps the ring');
  v = voiceStep(v, 0.005, 600);
  assert.equal(v.speaking, false, 'quiet for longer: it goes');
});

test('a still face gives a still crop; a face moving side to side gives a glide, frame by frame', async () => {
  const { nextGoal, easeBox, faceSquare } = await import('../src/model/huddle.ts');
  const video = { width: 640, height: 480 };
  // Sitting still: detections wobble by a few pixels; the goal does not move, so neither does the crop.
  let goal = null as ReturnType<typeof faceSquare> | null;
  let shown = faceSquare({ x: 270, y: 150, width: 100, height: 120 }, video);
  let settled = shown;
  for (let i = 0; i < 80; i++) {
    if (i === 40) settled = shown;
    const wobble = (i % 2 ? 1 : -1) * 3;
    goal = nextGoal(goal, faceSquare({ x: 270 + wobble, y: 150 - wobble, width: 100 + wobble, height: 120 }, video));
    for (let f = 0; f < 7; f++) shown = easeBox(shown, goal, 16.7, 220);
  }
  assert.deepEqual(shown, settled, 'once settled, a wobbling detection moves nothing');
  // Moving: detections 8 times a second, drawn at 60; no single frame moves the crop by much, and never past the face.
  const steps: number[] = [];
  let x = 150;
  for (let d = 0; d < 16; d++) {
    x += 20;
    goal = nextGoal(goal, faceSquare({ x, y: 150, width: 100, height: 120 }, video));
    for (let f = 0; f < 7; f++) {
      const before = shown.x;
      shown = easeBox(shown, goal, 16.7, 220);
      steps.push(Math.abs(shown.x - before));
      assert.ok(shown.x <= goal.x + 0.05 || before > goal.x, 'no overshoot');
    }
  }
  assert.ok(Math.max(...steps) < 12, `largest step in a frame: ${Math.max(...steps).toFixed(1)} px`);
});

test('a floating box is kept fully inside the room it may use', async () => {
  const { keepInside } = await import('../src/model/huddle.ts');
  const room = { left: 8, top: 60, right: 1000, bottom: 800 };
  assert.deepEqual(keepInside({ x: -50, y: 20, width: 200, height: 60 }, room), { x: 8, y: 60 });
  assert.deepEqual(keepInside({ x: 950, y: 790, width: 200, height: 60 }, room), { x: 800, y: 740 });
  assert.deepEqual(keepInside({ x: 100, y: 100, width: 200, height: 60 }, room), { x: 100, y: 100 });
});
