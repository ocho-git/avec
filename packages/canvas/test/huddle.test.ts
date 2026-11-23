import assert from 'node:assert/strict';
import { test } from 'node:test';
import { faceSquare, screenPlace, smoothBox, speakingNow } from '../src/model/huddle.ts';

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

test('a shared screen sits to the right of everything, the same for everyone', () => {
  const bounds = { x: 0, y: 40, width: 3000, height: 2000 };
  assert.deepEqual(screenPlace(bounds, 0, 16 / 10), { x: 3160, y: 40, width: 1280, height: 800 });
  assert.equal(screenPlace(bounds, 1, 16 / 10).x, 3160 + 1440, 'a second one beside it');
  assert.deepEqual(screenPlace({ x: 0, y: 0, width: 0, height: 0 }, 0, 0), { x: 160, y: 0, width: 1280, height: 800 });
});
