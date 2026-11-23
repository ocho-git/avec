import assert from 'node:assert/strict';
import { test } from 'node:test';
import { codecOf, driving, emptyStream, parseChunk, streamMessage } from '../src/model/stream.ts';

/** A chunk as serve-sim frames it: a 4-byte length of the tag and payload, the tag, the payload. */
const chunk = (tag: number, payload: number[]) => {
  const bytes = new Uint8Array(5 + payload.length);
  new DataView(bytes.buffer).setUint32(0, payload.length + 1);
  bytes[4] = tag;
  bytes.set(payload, 5);
  return bytes.buffer;
};

test('a chunk from the stream: its kind and payload; anything else is not one', () => {
  assert.deepEqual(parseChunk(chunk(2, [9, 8, 7])), { kind: 'key', data: new Uint8Array([9, 8, 7]) });
  assert.equal(parseChunk(chunk(3, [1]))?.kind, 'delta');
  assert.equal(parseChunk(chunk(4, [0xff, 0xd8]))?.kind, 'jpeg');
  assert.equal(parseChunk(chunk(7, [1])), null, 'an unknown tag');
  assert.equal(parseChunk(new Uint8Array([0, 0, 0, 9, 2, 1]).buffer), null, 'a length that does not fit');
  assert.equal(parseChunk(new ArrayBuffer(3)), null);
});

test('the codec named by an avcC description', () => {
  assert.equal(codecOf(new Uint8Array([1, 0x64, 0x00, 0x29, 0xff])), 'avc1.640029');
  assert.equal(codecOf(new Uint8Array([2, 0x64, 0, 0x29])), null, 'not an avcC');
});

test('what the room says: live, our name, the screen, who drives, a refusal', () => {
  let s = streamMessage(emptyStream, JSON.stringify({ t: 'stream', live: true, you: 'c1', screen: { width: 402, height: 874 } }));
  assert.deepEqual(s, { live: true, you: 'c1', screen: { width: 402, height: 874 }, driver: null, refused: null });
  s = streamMessage(s, JSON.stringify({ t: 'refused', reason: 'Ask the owner of this Mac.' }));
  assert.equal(s.refused, 'Ask the owner of this Mac.');
  s = streamMessage(s, JSON.stringify({ t: 'driver', driver: { conn: 'c2', person: { id: 'p_jip', name: 'Jip' } } }));
  assert.equal(driving(s), false);
  assert.equal(s.driver?.person.name, 'Jip');
  s = streamMessage(s, JSON.stringify({ t: 'driver', driver: { conn: 'c1', person: { id: 'p_me', name: 'Me' } } }));
  assert.equal(driving(s), true);
  assert.equal(s.refused, null, 'driving now: the refusal is gone');
  s = streamMessage(s, JSON.stringify({ t: 'stream', live: false }));
  assert.equal(s.live, false);
  assert.deepEqual(s.screen, { width: 402, height: 874 }, 'the screen is kept');
  assert.equal(streamMessage(s, 'not json'), s);
});
