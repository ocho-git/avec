import assert from 'node:assert/strict';
import { test } from 'node:test';
import { roomHeaders, streamOf } from '../src/room-headers.ts';
import type { Who } from '../src/core.ts';

const mac: Who = { kind: 'host', host: 'host_mine', owner: { kind: 'person', id: 'p_me', name: 'Me' } };

test("a client's own x-avec headers never reach the room", () => {
  const sent = new Headers({ upgrade: 'websocket', 'sec-websocket-key': 'k', 'x-avec-stream': 'host_theirs', 'x-avec-who': 'forged', 'x-avec-canvas': 'other', cookie: 'session=1', authorization: 'Bearer secret' });
  const headers = roomHeaders(sent, mac, 'c1');
  assert.equal(headers.get('x-avec-stream'), null, 'a log connection carries no stream, whatever the client said');
  assert.equal(headers.get('x-avec-canvas'), 'c1');
  assert.deepEqual(JSON.parse(decodeURIComponent(headers.get('x-avec-who')!)), mac);
  assert.equal(headers.get('upgrade'), 'websocket');
  assert.equal(headers.get('sec-websocket-key'), 'k');
  assert.equal(headers.get('cookie'), null);
  assert.equal(headers.get('authorization'), null);
  assert.equal(streamOf(headers, mac), undefined);
});

test('a stream connection names the Mac the Worker chose, and a Mac may only send its own', () => {
  assert.equal(roomHeaders(new Headers({ 'x-avec-stream': 'host_theirs' }), mac, 'c1', 'host_mine').get('x-avec-stream'), 'host_mine');
  assert.equal(streamOf(new Headers({ 'x-avec-stream': 'host_mine' }), mac), 'host_mine');
  assert.equal(streamOf(new Headers({ 'x-avec-stream': 'host_theirs' }), mac), null, 'posing as another Mac is refused');
  const viewer: Who = { kind: 'person', person: { kind: 'person', id: 'p_a', name: 'A' } };
  assert.equal(streamOf(new Headers({ 'x-avec-stream': 'host_theirs' }), viewer), 'host_theirs', 'a person may watch any Mac');
});
