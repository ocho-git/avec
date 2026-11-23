import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  admit, apply, comparable, emptyState, forShare, fromHost, parseClientMessage, parseServerMessage, replay,
  type Actor, type CanvasState, type Frame, type Lane, type LogEntry, type Op,
} from '../src/index.ts';

type Person = Actor & { kind: 'person' };
const jip: Person = { kind: 'person', id: 'p_jip', name: 'Jip' };
const anna: Person = { kind: 'person', id: 'p_anna', name: 'Anna' };
const local: Person = { kind: 'person', id: 'p_local', name: 'jip' }; // What the Mac's own page calls its owner.

/** A log and its state, as a host's daemon or the room holds them. */
class Log {
  entries: LogEntry[] = [];
  state: CanvasState = emptyState();
  add(entry: Omit<LogEntry, 'seq'>): LogEntry {
    const full = { ...entry, seq: this.entries.length + 1 };
    this.entries.push(full);
    apply(this.state, full);
    return full;
  }
}

/** One host and one room, with messages between them delivered in whatever order the schedule picks. */
function world(seed: number) {
  let random = seed;
  const pick = (n: number) => { random = (random * 1103515245 + 12345) & 0x7fffffff; return random % n; };
  let clock = 1000;
  const host = new Log(), room = new Log();
  let sentUp = 0; // The host's own entries the room has, by the host's numbering.
  let sentDown = 0; // The room's entries the host has looked at, by the room's numbering.
  const agent: Actor = { kind: 'agent', agent: 'claude', laneId: 'lane_zw', sessionId: 's1' };
  const lane: Lane = { id: 'lane_zw', title: 'zwaailicht', platform: 'ios', repoRoot: '/Users/jip/Developer/zwaailicht', branch: 'main', owner: 'p_local', createdAt: 0 };

  const up = (): boolean => {
    const next = host.entries[sentUp];
    if (!next) return false;
    sentUp++;
    const shared = forShare(next);
    if (!shared) return true;
    const admitted = fromHost(shared, room.state, 'host_mac', jip);
    assert.notEqual(typeof admitted, 'string', String(admitted));
    room.add(admitted as Omit<LogEntry, 'seq'>);
    return true;
  };
  const down = (): boolean => {
    const next = room.entries[sentDown];
    if (!next) return false;
    sentDown++;
    if (next.origin?.host === 'host_mac') return true; // Its own, come back round.
    host.add({ at: next.at, actor: next.actor, op: next.op, room: next.seq });
    // The host reacts only to what it has now received: it hands a tagged comment to its agent, which answers.
    const op = next.op;
    const comment = op.type === 'thread.opened' || op.type === 'comment.added' ? op.comment : undefined;
    if (comment?.mentions.some((m) => m.kind === 'agent')) {
      host.add({ at: ++clock, actor: agent, op: { type: 'comment.delivered', commentId: comment.id, sessionId: 's1' } });
      host.add({ at: ++clock, actor: agent, op: { type: 'comment.added', comment: { id: `c_reply${comment.id.slice(2)}`, threadId: comment.threadId, author: agent, text: 'Done.', mentions: [], reply: { status: 'done' }, createdAt: clock } } });
    }
    return true;
  };
  const person = (who: Person, op: Op) => {
    const admitted = admit(op, room.state, who, () => true, ++clock);
    assert.notEqual(typeof admitted, 'string', String(admitted));
    room.add({ at: clock, actor: who, op: admitted as Op });
  };
  /** Lets some messages through, or none: the network is slow, or the Mac is asleep. */
  const drift = () => { for (let i = pick(4); i > 0; i--) (pick(2) ? up : down)(); };
  const settle = () => { while (up() || down()) { /* until nothing is in flight */ } };
  const onHost = (actor: Actor, op: Op) => host.add({ at: ++clock, actor, op });
  /** The Mac's owner on the Mac's own page: admitted by the daemon, under the local name. */
  const onPage = (op: Op) => {
    const admitted = admit(op, host.state, local, () => true, ++clock);
    assert.notEqual(typeof admitted, 'string', String(admitted));
    host.add({ at: clock, actor: local, op: admitted as Op });
  };
  /** The Mac catches up with the room, without sending anything of its own. */
  const receive = () => { while (down()) { /* until it has everything */ } };
  return { host, room, lane, agent, clock: () => clock, drift, settle, receive, person, onHost, onPage };
}

const frame = (id: string): Frame => ({
  id, laneId: 'lane_zw', versionId: 'v_1', subject: { screenId: 'Menu', stateId: 'default' }, source: 'preview', title: 'Menu',
  image: { hash: 'a'.repeat(32), width: 1206, height: 2622, scale: 3 }, regions: [], capturedAt: 0,
});
const thread = (id: string, text: string): Op => ({
  type: 'thread.opened', thread: { id: `th_${id}`, anchor: { laneId: 'lane_zw', screenId: 'Menu' }, status: 'open', createdAt: 0 },
  comment: { id: `c_${id}`, threadId: `th_${id}`, author: { kind: 'system' }, text, mentions: [], createdAt: 0 },
});
const say = (threadId: string, id: string, text: string): Op => ({ type: 'comment.added', comment: { id: `c_${id}`, threadId: `th_${threadId}`, author: { kind: 'system' }, text, mentions: [], createdAt: 0 } });

/** The same afternoon, played with the network behaving differently each time. */
function afternoon(seed: number) {
  const w = world(seed);
  w.onHost({ kind: 'system' }, { type: 'lane.registered', lane: w.lane });
  w.onHost({ kind: 'system' }, { type: 'version.created', version: { id: 'v_1', laneId: 'lane_zw', n: 1, kind: 'commit', tree: 't1', files: [], summary: 'First', createdAt: 0 } });
  w.onHost({ kind: 'system' }, { type: 'frame.captured', frame: frame('f_000001') });
  w.settle(); // Others can only comment on a lane once the room has it.
  w.person(anna, thread('anna001', '@claude the title is cramped'));
  w.drift();
  w.person(anna, say('anna001', 'anna002', 'and the icon is off centre'));
  w.onPage(thread('jipp001', 'A note to self, written on the Mac'));
  w.drift();
  w.receive(); // Jip can only answer a thread his Mac has.
  w.onPage(say('anna001', 'jipp002', 'I agree with Anna'));
  w.person(anna, say('anna001', 'anna003', 'Written while Jip was typing'));
  w.person(anna, { type: 'thread.resolved', threadId: 'th_anna001' });
  w.drift();
  w.onPage({ type: 'thread.reopened', threadId: 'th_anna001' }); // He may not have seen her resolve yet.
  w.onHost(w.agent, { type: 'turn.started', turnId: 'turn_0001', laneId: 'lane_zw', sessionId: 's1' });
  w.drift();
  w.onHost(w.agent, { type: 'turn.ended', laneId: 'lane_zw', sessionId: 's1', summary: 'Gave the title room.' });
  w.onHost({ kind: 'system' }, { type: 'frame.captured', frame: frame('f_000002') });
  w.settle();
  return w;
}

test('host and room tell the same story however the network behaved', () => {
  const first = afternoon(1);
  // What does not depend on when the Mac happened to receive something.
  const outcome = (state: CanvasState) => ({
    threads: Object.fromEntries(Object.values(state.threads).map((t) => [t.id, t.status])),
    comments: Object.keys(state.comments).sort(), delivered: Object.keys(state.delivered).sort(),
    frames: state.current['lane_zw'], running: state.running,
  });
  const shared = (state: CanvasState) => {
    const { lanes: _lanes, ...rest } = comparable(state);
    return JSON.parse(JSON.stringify(rest).replaceAll('"p_local"', '"p_jip"').replaceAll('"name":"jip"', '"name":"Jip"'));
  };
  for (const seed of [2, 3, 5, 8, 13, 21, 34, 55, 89, 144]) {
    const again = afternoon(seed);
    assert.deepEqual(outcome(again.room.state), outcome(first.room.state), `seed ${seed}: the outcome differs`);
    // The host's log has the same story in another order, with its owner under the local name.
    assert.deepEqual(shared(again.host.state), shared(again.room.state), `seed ${seed}: host and room differ`);
    assert.deepEqual(comparable(replay(again.room.entries)), comparable(again.room.state), 'a replay of the room gives the room');
  }
  const room = first.room.state;
  const inThread = room.threadComments['th_anna001']!;
  assert.deepEqual([...inThread].sort(), ['c_anna001', 'c_anna002', 'c_anna003', 'c_jipp002', 'c_replyanna001']);
  assert.deepEqual(inThread, [...inThread].sort((a, b) => room.comments[a]!.createdAt - room.comments[b]!.createdAt), 'in the order they were written');
  assert.equal(inThread[0], 'c_anna001');
  assert.equal(room.threads['th_anna001']!.status, 'open', 'the reopen was later than the resolve');
  assert.equal(room.delivered['c_anna001']?.sessionId, 's1');
});

test('what a host forwards: its own entries, as its owner, with no path from the Mac', () => {
  const w = afternoon(7);
  const lane = w.room.state.lanes['lane_zw']!;
  assert.deepEqual([lane.repoRoot, lane.owner, lane.host], ['zwaailicht', 'p_jip', 'host_mac']);
  assert.ok(!JSON.stringify(w.room.entries).includes('/Users/jip'), 'no path leaves the Mac');
  assert.deepEqual(w.room.state.comments['c_jipp001']!.author, jip, 'the Mac\'s local page speaks as its owner');
  assert.equal(forShare({ seq: 9, at: 1, actor: anna, op: thread('x000001', 'hi'), room: 4 }), undefined, 'an entry copied down is not sent back up');
  const origins = w.room.entries.filter((e) => e.origin).map((e) => e.origin!.seq);
  assert.deepEqual(origins, [...origins].sort((a, b) => a - b), 'a host\'s entries keep their order');
});

test('a host speaks for its own lanes and its own owner only', () => {
  const w = afternoon(4);
  const state = w.room.state;
  const at = (op: Op, actor: Actor = { kind: 'system' }): LogEntry => ({ seq: 99, at: 5000, actor, op });
  const other = (entry: LogEntry) => fromHost(entry, state, 'host_other', anna);
  assert.equal(typeof other(at({ type: 'frame.captured', frame: frame('f_evil01') })), 'string', 'a still for another Mac\'s lane');
  assert.equal(typeof other(at({ type: 'lane.registered', lane: { ...w.lane, title: 'taken over' } })), 'string', 'another Mac\'s lane');
  assert.equal(typeof other(at({ type: 'turn.ended', laneId: 'lane_zw', sessionId: 's1', summary: 'x' })), 'string');
  const as = (op: Op, author: Actor): Op => (op.type === 'comment.added' ? { ...op, comment: { ...op.comment, author } } : op);
  assert.equal(typeof other(at(as(say('anna001', 'evil002', 'All done!'), w.agent), w.agent)), 'string', 'speaking as another Mac\'s agent');
  const reply: Op = { type: 'comment.added', comment: { id: 'c_evil003', threadId: 'th_anna001', author: { kind: 'agent', agent: 'claude', laneId: 'lane_other' }, text: 'Done.', mentions: [], reply: { status: 'done' }, createdAt: 1 } };
  assert.equal(typeof other(at(reply)), 'string', 'an agent\'s reply in a thread on another Mac');
  // Whatever name the other Mac's page gives its owner, the room writes the comment as that Mac's owner.
  const comment = other(at(as(say('anna001', 'anna009', 'From my own Mac'), jip), jip));
  assert.notEqual(typeof comment, 'string');
  const admitted = comment as Omit<LogEntry, 'seq'>;
  assert.deepEqual(admitted.actor, anna);
  assert.deepEqual(admitted.op.type === 'comment.added' && admitted.op.comment.author, anna);
  assert.deepEqual(admitted.origin, { host: 'host_other', seq: 99 });
});

test('a host\'s messages on the wire', () => {
  assert.deepEqual(parseClientMessage('{"t":"host","canvasId":"c1","have":12}'), { t: 'host', canvasId: 'c1', have: 12 });
  const entry = { seq: 3, at: 1, actor: { kind: 'system' }, op: { type: 'thread.resolved', threadId: 'th_1' } };
  assert.deepEqual(parseClientMessage(JSON.stringify({ t: 'forward', entries: [entry] })), { t: 'forward', entries: [entry] });
  assert.equal(parseClientMessage(JSON.stringify({ t: 'forward', entries: [{ ...entry, seq: 0 }] })), null);
  assert.equal(parseClientMessage(JSON.stringify({ t: 'forward', entries: [{ seq: 1, at: 1, actor: null, op: {} }] })), null);
  assert.deepEqual(parseClientMessage('{"t":"listening","lanes":["lane_1"]}'), { t: 'listening', lanes: ['lane_1'] });
  assert.deepEqual(parseServerMessage('{"t":"welcome","canvasId":"c1","head":40,"yours":17}'), { t: 'welcome', canvasId: 'c1', head: 40, yours: 17 });
  assert.deepEqual(parseServerMessage('{"t":"forwarded","upTo":21}'), { t: 'forwarded', upTo: 21 });
});

test('presence on the wire: only what a presence may hold gets through', () => {
  const sent = { t: 'presence', presence: { cursor: { view: 'grid', x: 120.5, y: -40, extra: 1 }, selection: 'frame:f_1', viewport: { view: 'grid', x: 0, y: 0, zoom: 0.5 }, chat: 'x'.repeat(300), command: 'rm -rf' } };
  assert.deepEqual(parseClientMessage(JSON.stringify(sent)), { t: 'presence', presence: { cursor: { view: 'grid', x: 120.5, y: -40 }, selection: 'frame:f_1', viewport: { view: 'grid', x: 0, y: 0, zoom: 0.5 }, chat: 'x'.repeat(120) } });
  assert.deepEqual(parseClientMessage('{"t":"presence","presence":{}}'), { t: 'presence', presence: {} }, 'nothing to show is still a presence: they are here');
  assert.deepEqual(parseClientMessage('{"t":"presence","presence":{"cursor":{"view":"elsewhere","x":1,"y":2},"viewport":{"view":"grid","x":0,"y":0,"zoom":0}}}'), { t: 'presence', presence: {} }, 'a bad part is dropped, not the whole');
  assert.equal(parseClientMessage('{"t":"presence","presence":[1]}'), null);
  assert.equal(parseClientMessage('{"t":"presence"}'), null);
  const person = { id: 'p_anna', name: 'Anna' };
  assert.deepEqual(parseServerMessage(JSON.stringify({ t: 'presence', conn: 'c1', person, presence: { cursor: { view: 'flows', x: 1, y: 2 } } })), { t: 'presence', conn: 'c1', person, presence: { cursor: { view: 'flows', x: 1, y: 2 } } });
  assert.deepEqual(parseServerMessage(JSON.stringify({ t: 'here', you: 'c2', people: [{ conn: 'c1', person }] })), { t: 'here', you: 'c2', people: [{ conn: 'c1', person }] });
  assert.equal(parseServerMessage(JSON.stringify({ t: 'here', you: 'c2', people: [{ conn: 'c1' }] })), null);
  assert.deepEqual(parseServerMessage('{"t":"left","conn":"c1"}'), { t: 'left', conn: 'c1' });
});
