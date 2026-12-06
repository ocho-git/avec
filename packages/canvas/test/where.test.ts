import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ServerMessage } from '@avec/protocol';
import { daemonSource, type Socket } from '../src/store/daemon.ts';
import { whereIsLog } from '../src/store/where.ts';

test('at the root the page is the daemon\'s, as before', () => {
  assert.deepEqual(whereIsLog({ protocol: 'http:', host: '127.0.0.1:4747', pathname: '/' }), { mode: 'local', canvasId: 'local', sync: 'ws://127.0.0.1:4747/sync', imageBase: '' });
  assert.equal(whereIsLog({ protocol: 'http:', host: 'x', pathname: '/c/' }).mode, 'local', 'no id: not a shared canvas');
  assert.equal(whereIsLog({ protocol: 'http:', host: 'x', pathname: '/cx/abc' }).mode, 'local');
  assert.equal(whereIsLog({ protocol: 'http:', host: 'x', pathname: '/c/a.b' }).mode, 'local', 'ids are letters, digits, _ and - only');
});

test('under /c/<id> the page is a shared canvas: its log, images and uploads are under that prefix', () => {
  assert.deepEqual(whereIsLog({ protocol: 'https:', host: 'avec.example', pathname: '/c/team_A-1' }), {
    mode: 'shared',
    canvasId: 'team_A-1',
    sync: 'wss://avec.example/c/team_A-1/sync',
    imageBase: '/c/team_A-1',
  });
  // Any deeper path is the same page.
  assert.equal(whereIsLog({ protocol: 'http:', host: '127.0.0.1:8787', pathname: '/c/abc/lane/whatever' }).sync, 'ws://127.0.0.1:8787/c/abc/sync');
  assert.equal(whereIsLog({ protocol: 'http:', host: 'h', pathname: '/c/abc/' }).canvasId, 'abc');
});

function fakeSocket() {
  const sent: string[] = [];
  const socket: Socket = { onopen: null, onmessage: null, onclose: null, onerror: null, send: (d) => void sent.push(d), close: () => socket.onclose?.({}) };
  return { socket, sent, receive: (m: ServerMessage | string) => socket.onmessage?.({ data: typeof m === 'string' ? m : JSON.stringify(m) }) };
}

const sink = () => ({ seq: () => 0, entries: () => true, reset() {}, status() {} });

/** Waits until `ok` holds, or gives up after `ms`: a busy machine may be slow, but never makes a test hang. */
async function until(ok: () => boolean, ms = 2000): Promise<boolean> {
  const end = Date.now() + ms;
  while (!ok() && Date.now() < end) await new Promise((r) => setTimeout(r, 5));
  return ok();
}

test('in a room the hello names the canvas, a ping goes out on the beat, and a pong is ignored', async (t) => {
  const fake = fakeSocket();
  const source = daemonSource({ name: 'room', canvasId: 'abc', url: 'ws://h/c/abc/sync', imageBase: '/c/abc', heartbeatMs: 10, open: () => fake.socket });
  assert.equal(source.name, 'room');
  assert.equal(source.imageBase, '/c/abc');
  const { stop } = source.start(sink());
  // Stopped whatever happens below, so the beat never outlives the test.
  t.after(stop);
  fake.socket.onopen?.({});
  assert.deepEqual(JSON.parse(fake.sent[0]!), { t: 'hello', canvasId: 'abc', since: 0 });
  fake.receive({ t: 'welcome', canvasId: 'abc', head: 0 });
  const pings = () => fake.sent.filter((d) => d === 'ping').length;
  // The room answers each ping; a line that answers nothing is dropped (store.test.ts).
  assert.ok(await until(() => (fake.receive('pong'), pings() >= 2)), `pings: ${pings()}`);
  fake.receive('pong');
  stop();
  const after = fake.sent.length;
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(fake.sent.length, after, 'no beat after stopping');
});

test('the daemon on this Mac gets no ping', async (t) => {
  const fake = fakeSocket();
  const { stop } = daemonSource({ open: () => fake.socket }).start(sink());
  t.after(stop);
  fake.socket.onopen?.({});
  fake.receive({ t: 'welcome', canvasId: 'local', head: 0 });
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(fake.sent.map((d) => (d === 'ping' ? d : JSON.parse(d).t)), ['hello']);
  stop();
});
