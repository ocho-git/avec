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

test('a huddle is left after ten minutes hidden with nobody speaking, and only then', async () => {
  const { awayTooLong, AWAY_MS } = await import('../src/model/huddle.ts');
  const now = 1_000_000_000;
  const quiet = now - AWAY_MS;
  assert.equal(awayTooLong({ hiddenSince: quiet, lastVoice: quiet - 1, floating: false, now }), true);
  assert.equal(awayTooLong({ hiddenSince: null, lastVoice: 0, floating: false, now }), false, 'in front of someone');
  assert.equal(awayTooLong({ hiddenSince: quiet + 1, lastVoice: 0, floating: false, now }), false, 'not hidden long enough');
  assert.equal(awayTooLong({ hiddenSince: quiet, lastVoice: now - 60_000, floating: false, now }), false, 'someone spoke a minute ago');
  assert.equal(awayTooLong({ hiddenSince: quiet, lastVoice: 0, floating: true, now }), false, 'floating in its own window');
});

test('echo: a microphone that follows the others is held quiet while they speak, and only then', async () => {
  const { echoStep, quietEcho } = await import('../src/model/huddle.ts');
  // Someone else speaks in bursts; this microphone hears them back at a fifth, one reading late.
  const voice = (i: number) => (Math.sin(i / 3) > 0 ? 0.08 + 0.04 * Math.sin(i * 1.7) : 0.005);
  let s = quietEcho;
  let opened = 0;
  for (let i = 0; i < 120; i++) {
    const r = echoStep(s, i > 0 ? voice(i - 1) * 0.2 : 0, voice(i), i * 70);
    s = r.state;
    if (i > 80 && voice(i) > 0.05 && r.open) opened++;
  }
  assert.equal(s.leaking, true);
  assert.equal(opened, 0, 'held while they speak');
  // They stop: the microphone sends again after the tail.
  let r = echoStep(s, 0.001, 0.001, 200 * 70);
  assert.equal(r.open, true);
  // Talking over them, loudly: it sends.
  r = echoStep(r.state, 0.2, 0.08, 201 * 70);
  assert.equal(r.open, true);
});

test('echo: two people simply talking is not echo', async () => {
  const { echoStep, quietEcho } = await import('../src/model/huddle.ts');
  let s = quietEcho;
  for (let i = 0; i < 120; i++) {
    const them = Math.sin(i / 3) > 0 ? 0.09 : 0.004;
    const me = Math.sin(i / 5 + 2) > 0.3 ? 0.1 + 0.03 * Math.cos(i) : 0.003;
    s = echoStep(s, me, them, i * 70).state;
  }
  assert.equal(s.leaking, false);
});

test('echo: on speakers the microphone is held while others speak from the start, unless someone talks over them', async () => {
  const { echoStep, quietEcho, onSpeakers } = await import('../src/model/huddle.ts');
  assert.equal(onSpeakers('Default - MacBook Pro Speakers (Built-in)'), true);
  assert.equal(onSpeakers('AirPods Pro'), false);
  assert.equal(onSpeakers('External Headphones'), false);
  assert.equal(onSpeakers('Studio Display Speakers'), true);
  assert.equal(onSpeakers(''), null);
  const s = { ...quietEcho, speakers: true };
  assert.equal(echoStep(s, 0.02, 0.09, 0).open, false, 'their echo, held');
  assert.equal(echoStep(s, 0.12, 0.09, 0).open, true, 'talking over them');
  assert.equal(echoStep(s, 0.02, 0.001, 1000).open, true, 'nobody else speaking');
  assert.equal(echoStep(quietEcho, 0.02, 0.09, 0).open, true, 'headphones: never held');
});

test('echo: on speakers, what this microphone hears of the others is learned, so a normal voice gets through', async () => {
  const { echoStep, quietEcho } = await import('../src/model/huddle.ts');
  let s = { ...quietEcho, speakers: true };
  // Three seconds of the others speaking, heard back faintly (a tenth), with now and then a word of mine on top.
  for (let i = 0; i < 45; i++) s = echoStep(s, i % 9 === 0 ? 0.06 : 0.008, 0.08, i * 70).state;
  assert.equal(echoStep(s, 0.05, 0.08, 46 * 70).open, true, 'a normal voice over them gets through');
  assert.equal(echoStep(s, 0.012, 0.08, 47 * 70).open, false, 'their echo does not');
});

test('speaking: a quiet microphone is heard, and a noisy room is not mistaken for speech', async () => {
  const { voiceStep } = await import('../src/model/huddle.ts');
  // A quiet microphone: room at 0.002, words at about 0.02 (under the old fixed bar of 0.035).
  let v = { speaking: false, lastLoud: 0 };
  for (let i = 0; i < 40; i++) v = voiceStep(v, 0.002, i * 70);
  assert.equal(v.speaking, false, 'room');
  v = voiceStep(v, 0.02, 41 * 70);
  assert.equal(v.speaking, true, 'a quiet word is speech');
  // A noisy room: steady hum at 0.012, which the old bar of 0.035 ignored too, and which must stay quiet here.
  let n = { speaking: false, lastLoud: 0 };
  for (let i = 0; i < 200; i++) n = voiceStep(n, 0.012 + (i % 3) * 0.001, i * 70);
  assert.equal(n.speaking, false, 'hum is not speech');
  n = voiceStep(n, 0.06, 201 * 70);
  assert.equal(n.speaking, true, 'a word over the hum is');
});
