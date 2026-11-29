// The room itself (worker/room.ts), run in Node with a stand-in for the Durable Object around it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Lane, LogEntry } from '@avec/protocol';
import { roomHeaders } from '../src/room-headers.ts';
import type { Who } from '../src/core.ts';
import { FakeSocket, makeRoom } from './room/harness.ts';

const jip = { kind: 'person', id: 'p_jip', name: 'Jip' } as const;
const anna = { kind: 'person', id: 'p_anna', name: 'Anna' } as const;
const macA: Who = { kind: 'host', host: 'host_aaa', owner: jip, role: 'owner' };
const macB: Who = { kind: 'host', host: 'host_bbb', owner: anna, role: 'member' };
const lane = (id: string): Lane => ({ id, title: id, platform: 'ios', repoRoot: id, branch: 'main', owner: 'x', createdAt: 0 });

test('a Mac that asks to send another Mac’s stream is refused by the room', async () => {
  const { connect } = await makeRoom();
  const forged = await connect(roomHeaders(new Headers(), macA, 'c1', 'host_bbb'));
  assert.ok(forged instanceof Response && forged.status === 403);
  const own = await connect(roomHeaders(new Headers(), macA, 'c1', 'host_aaa'));
  assert.ok(own instanceof FakeSocket);
});

test('a Mac that reconnects misses nothing sent while the room looked up the canvas’s owner', async () => {
  const { connect, say, env } = await makeRoom();
  const a = (await connect(roomHeaders(new Headers(), macA, 'c1'))) as FakeSocket;
  const b = (await connect(roomHeaders(new Headers(), macB, 'c1'))) as FakeSocket;
  await say(b, { t: 'host', canvasId: 'c1', have: 0 });
  // Mac A says hello; the room's look-up of the canvas's owner is slow.
  const open = env.DB.hold();
  const hello = say(a, { t: 'host', canvasId: 'c1', have: 0 });
  // Meanwhile Mac B forwards its lane.
  const entry: LogEntry = { seq: 1, at: 1, actor: { kind: 'system' }, op: { type: 'lane.registered', lane: lane('lane_b') } };
  await say(b, { t: 'forward', entries: [entry] });
  open();
  await hello;
  const got = a.messages().filter((m) => m.t === 'welcome' || m.t === 'entries');
  assert.equal(got[0]?.t, 'welcome', 'the welcome comes before any entry');
  const seqs = got.flatMap((m) => (m.t === 'entries' ? (m.entries as LogEntry[]).map((e) => e.seq) : []));
  assert.deepEqual(seqs, [1], 'Mac B’s entry arrives once, after the welcome');
});

test('signing out and unlinking close the right connections in the room itself', async () => {
  const { room, connect } = await makeRoom();
  const page = (await connect(roomHeaders(new Headers(), { kind: 'person', person: jip }, 'c1'))) as FakeSocket;
  const mac = (await connect(roomHeaders(new Headers(), macA, 'c1'))) as FakeSocket;
  const other = (await connect(roomHeaders(new Headers(), macB, 'c1'))) as FakeSocket;
  assert.equal(await room.disconnect({ person: 'p_jip' }), 1);
  assert.ok(page.closed && !mac.closed, 'his page closes; his Mac stays');
  assert.equal(await room.disconnect({ host: 'host_aaa' }), 1);
  assert.ok(mac.closed && !other.closed);
});
