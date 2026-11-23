import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseTouch } from '../src/live.ts';

test('a canvas may send touches to the simulator, and nothing else', () => {
  assert.deepEqual(parseTouch('{"type":"begin","x":0.5,"y":0.25}'), { type: 'begin', x: 0.5, y: 0.25 });
  assert.deepEqual(parseTouch('{"type":"end","x":1,"y":0,"edge":3,"command":"rm"}'), { type: 'end', x: 1, y: 0 }, 'extra fields are dropped');
  for (const bad of [
    'not json', '[]', '{"type":"key","x":0.5,"y":0.5}', '{"type":"begin","x":"0.5","y":0.5}', '{"type":"move","x":1.2,"y":0.5}',
    '{"type":"move","x":0.5,"y":-0.1}', '{"type":"move","x":null,"y":0.5}', '{"command":"open -a Calculator"}', `{"type":"begin","x":0.5,"y":0.5,"pad":"${'x'.repeat(300)}"}`,
  ]) assert.equal(parseTouch(bad), null, bad);
});
