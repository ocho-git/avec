import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseInput, parseTouch } from '../src/live.ts';
import { Chunks } from '../src/stream.ts';

test('a canvas may send touches to the simulator, and nothing else', () => {
  assert.deepEqual(parseTouch('{"type":"begin","x":0.5,"y":0.25}'), { type: 'begin', x: 0.5, y: 0.25 });
  assert.deepEqual(parseTouch('{"type":"end","x":1,"y":0,"edge":3,"command":"rm"}'), { type: 'end', x: 1, y: 0 }, 'extra fields are dropped');
  for (const bad of [
    'not json', '[]', '{"type":"key","x":0.5,"y":0.5}', '{"type":"begin","x":"0.5","y":0.5}', '{"type":"move","x":1.2,"y":0.5}',
    '{"type":"move","x":0.5,"y":-0.1}', '{"type":"move","x":null,"y":0.5}', '{"command":"open -a Calculator"}', `{"type":"begin","x":0.5,"y":0.5,"pad":"${'x'.repeat(300)}"}`,
  ]) assert.equal(parseTouch(bad), null, bad);
});

test('a canvas may type on the simulator and press home, by a fixed table of keys', () => {
  assert.deepEqual(parseInput('{"type":"key","phase":"down","code":"KeyA"}'), { type: 'key', phase: 'down', usage: 4 });
  assert.deepEqual(parseInput('{"type":"key","phase":"up","code":"KeyZ"}'), { type: 'key', phase: 'up', usage: 29 });
  assert.deepEqual(parseInput('{"type":"key","phase":"down","code":"Digit1"}'), { type: 'key', phase: 'down', usage: 30 });
  assert.deepEqual(parseInput('{"type":"key","phase":"down","code":"Digit0"}'), { type: 'key', phase: 'down', usage: 39 });
  assert.deepEqual(parseInput('{"type":"key","phase":"down","code":"Enter","usage":999}'), { type: 'key', phase: 'down', usage: 40 }, 'the usage comes from the table, never from the sender');
  assert.deepEqual(parseInput('{"type":"key","phase":"down","code":"Backspace"}'), { type: 'key', phase: 'down', usage: 42 });
  assert.deepEqual(parseInput('{"type":"button","button":"home"}'), { type: 'button', button: 'home' });
  assert.deepEqual(parseInput('{"type":"move","x":0.5,"y":0.5}'), { type: 'move', x: 0.5, y: 0.5 });
  for (const bad of [
    '{"type":"key","phase":"down","usage":4}', '{"type":"key","phase":"press","code":"KeyA"}', '{"type":"key","phase":"down","code":"MetaLeft"}',
    '{"type":"key","phase":"down","code":"constructor"}', '{"type":"key","phase":"down","code":"F5"}', '{"type":"button","button":"siri"}',
    '{"type":"button","page":12,"usage":64}', '{"type":"exec","command":"open -a Calculator"}', '{"type":"orientation","orientation":"landscape"}',
  ]) assert.equal(parseInput(bad), null, bad);
});

test('the simulator\'s stream is cut into its chunks however the bytes arrive', () => {
  const chunk = (tag: number, payload: number[]) => Buffer.concat([Buffer.from([0, 0, 0, payload.length + 1, tag]), Buffer.from(payload)]);
  const all = Buffer.concat([chunk(1, [9, 9]), chunk(2, [1, 2, 3, 4]), chunk(3, [])]);
  const whole = new Chunks().push(all);
  assert.deepEqual(whole.map((c) => [c[4], c.length]), [[1, 7], [2, 9], [3, 5]]);
  const pieces = new Chunks();
  const got = [...all].flatMap((byte) => pieces.push(Uint8Array.of(byte)));
  assert.deepEqual(got.map((c) => [...c]), whole.map((c) => [...c]), 'one byte at a time gives the same chunks');
  assert.throws(() => new Chunks().push(Buffer.from([0xff, 0xff, 0xff, 0xff, 1])), /Not a stream/);
});
