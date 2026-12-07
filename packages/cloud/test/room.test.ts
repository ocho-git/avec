// The room itself (worker/room.ts), run in Node with a stand-in for the Durable Object around it.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import type { Lane, LogEntry } from '@avec/protocol';
import { roomHeaders } from '../src/room-headers.ts';
import type { Who } from '../src/core.ts';
import { FakeSocket, makeRoom, makeWorker } from './room/harness.ts';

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
  const entry: LogEntry = { seq: 1, at: 1, actor: { kind: 'system' }, op: { type: 'lane.registered', lane: lane('lane_bbbbbb') } };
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

test('a picture is kept per Mac: another Mac cannot put one where this Mac’s is looked for', async () => {
  const { call, asMac, asPerson } = await makeWorker();
  const hash = 'a'.repeat(32);
  const put = (host: string, body: string) => call(`/c/c1/images/${hash}`, { method: 'PUT', body, headers: { ...asMac(host), 'content-type': 'image/webp', 'content-length': String(body.length) } });
  // The other Mac gets there first with its own bytes under the same name.
  assert.equal((await put('host_evil', 'forged')).status, 200);
  assert.equal((await put('host_real', 'honest')).status, 200, 'not refused: the honest Mac’s upload never blocks');
  const read = async (query: string) => (await call(`/c/c1/images/${hash}${query}`, { headers: asPerson })).text();
  assert.equal(await read('?host=host_real'), 'honest', 'a page that names the Mac gets that Mac’s picture');
  assert.equal(await read('?host=host_evil'), 'forged');
  assert.equal(await read(''), 'forged', 'a page from before gets the canvas-wide copy, as before');
  // A Mac asking whether it already sent a picture is told about its own copy only.
  assert.equal((await call(`/c/c1/images/${'b'.repeat(32)}`, { method: 'HEAD', headers: asMac('host_real') })).status, 404);
  assert.equal((await call(`/c/c1/images/${hash}`, { method: 'HEAD', headers: asMac('host_real') })).status, 200);
  assert.equal((await call(`/c/c1/images/${hash}?host=nope`, { headers: asPerson })).status, 400);
});

test('a still’s details are kept once for the canvas, and only under the hash of their bytes', async () => {
  const { call, asMac, asPerson } = await makeWorker();
  const body = JSON.stringify({ regions: [{ kind: 'Button', label: 'Menu', frame: { x: 1, y: 2, width: 3, height: 4 } }], boxes: [] });
  const name = createHash('sha256').update(body).digest('hex').slice(0, 32);
  const put = (at: string, bytes: string, headers: Record<string, string> = asMac('host_real')) => call(`/c/c1/details/${at}`, { method: 'PUT', body: bytes, headers: { ...headers, 'content-type': 'application/json', 'content-length': String(bytes.length) } });
  assert.equal((await put(name, '{"regions":[],"boxes":[]}')).status, 400, 'bytes that are not what the name says are refused');
  assert.equal((await put(name, body, asPerson)).status, 401, 'only a Mac puts them');
  assert.equal((await put(name, body)).status, 200);
  assert.equal((await call(`/c/c1/details/${name}`, { method: 'HEAD', headers: asMac('host_real') })).status, 200);
  const read = await call(`/c/c1/details/${name}`, { headers: asPerson });
  assert.equal(read.headers.get('content-type'), 'application/json');
  assert.equal(await read.text(), body);
  assert.equal((await call(`/c/c1/details/${name}`)).status, 401, 'not for someone who is not on the canvas');
  assert.equal((await call(`/c/c1/details/${'c'.repeat(32)}`, { headers: asPerson })).status, 404);
  // Named right, but not a still's details: refused, as the log refuses such regions.
  for (const bad of [JSON.stringify({ regions: [{ kind: 'Button' }], boxes: [] }), JSON.stringify({ regions: [{ kind: 'Button', label: 'x'.repeat(2001), frame: { x: 1, y: 2, width: 3, height: 4 } }], boxes: [] }), 'not json']) {
    const badName = createHash('sha256').update(bad).digest('hex').slice(0, 32);
    assert.equal((await put(badName, bad)).status, 400, bad.slice(0, 40));
  }
});

test('a second hello on a ready socket is not sent entries ahead of its catch-up', async () => {
  const { connect, say, env } = await makeRoom();
  const a = (await connect(roomHeaders(new Headers(), macA, 'c1'))) as FakeSocket;
  const b = (await connect(roomHeaders(new Headers(), macB, 'c1'))) as FakeSocket;
  await say(b, { t: 'host', canvasId: 'c1', have: 0 });
  await say(a, { t: 'host', canvasId: 'c1', have: 0 });
  a.sent.length = 0;
  // Mac A says hello again (it found itself in a new room); the look-up is slow; Mac B forwards meanwhile.
  const open = env.DB.hold();
  const hello = say(a, { t: 'host', canvasId: 'c1', have: 0 });
  await say(b, { t: 'forward', entries: [{ seq: 1, at: 1, actor: { kind: 'system' }, op: { type: 'lane.registered', lane: lane('lane_bbbbbb') } }] });
  open();
  await hello;
  const got = a.messages().filter((m) => m.t === 'welcome' || m.t === 'entries');
  assert.equal(got[0]?.t, 'welcome');
  assert.equal(got.flatMap((m) => (m.t === 'entries' ? (m.entries as LogEntry[]) : [])).length, 1);
});

test('taking someone off is said in the log once, however often the close is asked for', async () => {
  const { room, connect, say } = await makeRoom();
  const a = (await connect(roomHeaders(new Headers(), macA, 'c1'))) as FakeSocket;
  await say(a, { t: 'host', canvasId: 'c1', have: 0 });
  await room.kick('p_anna', 1000);
  await room.kick('p_anna', 1000);
  const removed = () => a.messages().flatMap((m) => (m.t === 'entries' ? (m.entries as LogEntry[]) : [])).filter((e) => e.op.type === 'member.removed').length;
  assert.equal(removed(), 1);
  await room.kick('p_anna', 2000); // Invited again and taken off again: a new removal.
  assert.equal(removed(), 2);
});

test('a Mac’s progress reaches people beside the log, only for its own lanes, and is never stored', async () => {
  const { connect, say, ctx } = await makeRoom();
  const a = (await connect(roomHeaders(new Headers(), macA, 'c1'))) as FakeSocket;
  const page = (await connect(roomHeaders(new Headers(), { kind: 'person', person: anna, role: 'member' }, 'c1'))) as FakeSocket;
  await say(a, { t: 'host', canvasId: 'c1', have: 0 });
  await say(a, { t: 'forward', entries: [{ seq: 1, at: 1, actor: { kind: 'system' }, op: { type: 'lane.registered', lane: lane('lane_aaaaaa') } }] });
  await say(page, { t: 'hello', canvasId: 'c1', since: 0 });
  await say(a, { t: 'progress', progress: { work: {}, captures: { lane_aaaaaa: { versionId: 'v_aaaaaa', phase: 'updating', at: 5 }, lane_bbbbbb: { versionId: 'v_bbbbbb', phase: 'updating', at: 5 } } } });
  const said = page.messages().filter((m) => m.t === 'progress').at(-1) as { progress: { captures: Record<string, unknown> } } | undefined;
  assert.deepEqual(Object.keys(said?.progress.captures ?? {}), ['lane_aaaaaa'], 'not another Mac’s lane');
  const rows = ctx.storage.sql.exec("select count(*) as n from log where op like '%capture.updated%'").toArray() as { n: number }[];
  assert.equal(rows[0]!.n, 0, 'not in the log');
});

test('the room saves its state in parts in its own SQLite and wakes from it', async () => {
  const { connect, say, ctx, wake } = await makeRoom();
  const a = (await connect(roomHeaders(new Headers(), macA, 'c1'))) as FakeSocket;
  await say(a, { t: 'host', canvasId: 'c1', have: 0 });
  const entries: LogEntry[] = [{ seq: 1, at: 1, actor: { kind: 'system' }, op: { type: 'lane.registered', lane: lane('lane_aaaaaa') } }];
  for (let i = 2; i <= 520; i++) entries.push({ seq: i, at: i, actor: { kind: 'agent', agent: 'claude', laneId: 'lane_aaaaaa', sessionId: 's' }, op: { type: 'agent.message', laneId: 'lane_aaaaaa', sessionId: 's', text: `step ${i}` } });
  for (let i = 0; i < entries.length; i += 100) await say(a, { t: 'forward', entries: entries.slice(i, i + 100) });
  const parts = ctx.storage.sql.exec('select count(*) as n from snapshot').toArray() as { n: number }[];
  assert.ok(parts[0]!.n >= 1, 'saved');
  // After a sleep: a person says hello and gets the whole log, from SQLite past the snapshot.
  const woken = wake();
  const page = (await connect(roomHeaders(new Headers(), { kind: 'person', person: anna, role: 'member' }, 'c1'))) as FakeSocket;
  await woken.webSocketMessage(page as never, JSON.stringify({ t: 'hello', canvasId: 'c1', since: 0 }));
  const got = page.messages().flatMap((m) => (m.t === 'entries' ? (m.entries as LogEntry[]) : []));
  assert.equal(got.length, 520);
  const welcome = page.messages().find((m) => m.t === 'welcome') as { head?: number } | undefined;
  assert.equal(welcome?.head, 520);
});

test('when a Mac leaves, pages are told its progress is gone', async () => {
  const { connect, say, room } = await makeRoom();
  const a = (await connect(roomHeaders(new Headers(), macA, 'c1'))) as FakeSocket;
  const page = (await connect(roomHeaders(new Headers(), { kind: 'person', person: anna, role: 'member' }, 'c1'))) as FakeSocket;
  await say(a, { t: 'host', canvasId: 'c1', have: 0 });
  await say(a, { t: 'forward', entries: [{ seq: 1, at: 1, actor: { kind: 'system' }, op: { type: 'lane.registered', lane: lane('lane_aaaaaa') } }] });
  await say(page, { t: 'hello', canvasId: 'c1', since: 0 });
  await say(a, { t: 'progress', progress: { work: {}, captures: { lane_aaaaaa: { versionId: 'v_aaaaaa', phase: 'updating', at: 5 } } } });
  a.close(1000, 'bye');
  await (room as unknown as { webSocketClose(ws: unknown): Promise<void> }).webSocketClose(a);
  const last = page.messages().filter((m) => m.t === 'progress').at(-1) as unknown as { progress: { captures: Record<string, unknown> } };
  assert.deepEqual(last.progress.captures, {});
});

test('what a person has in view reaches the lane’s Mac as a hint, at most twice a second, and nothing else does', async () => {
  const { connect, say, room } = await makeRoom();
  const a = (await connect(roomHeaders(new Headers(), macA, 'c1'))) as FakeSocket;
  const b = (await connect(roomHeaders(new Headers(), macB, 'c1'))) as FakeSocket;
  const page = (await connect(roomHeaders(new Headers(), { kind: 'person', person: anna, role: 'member' }, 'c1'))) as FakeSocket;
  await say(a, { t: 'host', canvasId: 'c1', have: 0 });
  await say(b, { t: 'host', canvasId: 'c1', have: 0 });
  await say(a, { t: 'forward', entries: [{ seq: 1, at: 1, actor: { kind: 'system' }, op: { type: 'lane.registered', lane: lane('lane_aaaaaa') } }] });
  await say(page, { t: 'inView', laneId: 'lane_aaaaaa', keys: ['screen:Home/list@iPhone SE 3'] });
  assert.equal(a.messages().filter((m) => m.t === 'inViewHint').length, 0, 'not before hello');
  await say(page, { t: 'hello', canvasId: 'c1', since: 0 });
  await say(page, { t: 'inView', laneId: 'lane_aaaaaa', keys: ['screen:*@iPhone SE 3', 'screen:Home/list'] });
  await say(page, { t: 'inView', laneId: 'lane_aaaaaa', keys: ['screen:Home/other'] });
  await say(page, { t: 'inView', laneId: 'lane_nothere', keys: ['screen:Home/list'] });
  const hints = () => a.messages().filter((m) => m.t === 'inViewHint') as unknown as { laneId: string; keys: string[]; from: string }[];
  assert.equal(hints().length, 1, 'the second within half a second waits');
  assert.deepEqual([hints()[0]!.laneId, hints()[0]!.keys], ['lane_aaaaaa', ['screen:*@iPhone SE 3', 'screen:Home/list']]);
  assert.match(hints()[0]!.from, /^p_anna\//, 'who it is, for the Mac to bound each person');
  await say(page, { t: 'inView', laneId: 'lane_aaaaaa', keys: ['screen:Home/newest'] });
  await new Promise((resolve) => setTimeout(resolve, 600));
  assert.equal(hints().length, 2, 'the newest is sent when the half second ends');
  assert.deepEqual(hints()[1]!.keys, ['screen:Home/newest']);
  assert.equal(b.messages().filter((m) => m.t === 'inViewHint').length, 0, 'only the lane’s own Mac');
  // The page goes: the Mac is told it has nothing in view any more.
  page.close(1000, 'bye');
  await (room as unknown as { webSocketClose(ws: unknown): Promise<void> }).webSocketClose(page);
  assert.deepEqual(hints().at(-1)!.keys, []);
});
