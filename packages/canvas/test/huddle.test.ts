import assert from 'node:assert/strict';
import { test } from 'node:test';
import { speakingNow } from '../src/model/huddle.ts';

// The face crop's following is in facefollow.test.ts.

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

test('a floating box is kept fully inside the room it may use', async () => {
  const { keepInside } = await import('../src/model/huddle.ts');
  const room = { left: 8, top: 60, right: 1000, bottom: 800 };
  assert.deepEqual(keepInside({ x: -50, y: 20, width: 200, height: 60 }, room), { x: 8, y: 60 });
  assert.deepEqual(keepInside({ x: 950, y: 790, width: 200, height: 60 }, room), { x: 800, y: 740 });
  assert.deepEqual(keepInside({ x: 100, y: 100, width: 200, height: 60 }, room), { x: 100, y: 100 });
});

test('faces in the cluster are as large as asked, but never larger than fits in the room', async () => {
  const { clusterFaceSize } = await import('../src/model/huddle.ts');
  const room = { left: 8, top: 50, right: 1432, bottom: 892 };
  assert.equal(clusterFaceSize(224, 4, false, room), 224, 'four large faces in a row fit a wide window');
  // Eight faces in a row on a 900 px window: (884 - 12 - 56) / 8 = 102.
  assert.equal(clusterFaceSize(224, 8, false, { left: 8, top: 50, right: 892, bottom: 552 }), 102);
  // A column in a short window: limited by its height.
  assert.equal(clusterFaceSize(224, 3, true, { left: 8, top: 50, right: 1432, bottom: 552 }), 158);
  // Across: a short window limits a row too; never below the smallest.
  assert.equal(clusterFaceSize(224, 1, false, { left: 0, top: 0, right: 1000, bottom: 150 }), 138);
  assert.equal(clusterFaceSize(224, 30, false, { left: 0, top: 0, right: 400, bottom: 300 }), 32);
});
