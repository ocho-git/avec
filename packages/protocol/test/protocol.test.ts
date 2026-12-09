import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  apply, avecVersion, capReply, commentsOf, currentFrames, emptyState, LogGapError, matchesElement, mayPropose, parseClientMessage, parseServerMessage,
  parseMentions, replay, replyLimit, subjectKey, taggedAgents, validateMap,
  type Actor, type Frame, type LogEntry, type Op, type ScreenMap,
} from '../src/index.ts';

const jip: Actor = { kind: 'person', id: 'p_jip', name: 'Jip' };
const claude: Actor = { kind: 'agent', agent: 'claude', laneId: 'lane_1', sessionId: 's1' };
const system: Actor = { kind: 'system' };

const frame = (id: string, versionId: string, stateId: string): Frame => ({
  id, laneId: 'lane_1', versionId, subject: { screenId: 'IncidentDetail', stateId }, source: 'preview', title: 'Incident detail',
  image: { hash: `hash-${id}`, width: 1206, height: 2622, scale: 3 },
  regions: [{ identifier: 'SheetHeader.backButton', label: 'Terug', kind: 'Button', frame: { x: 16, y: 82, width: 44, height: 44 } }],
  capturedAt: 0,
});

const map: ScreenMap = {
  version: 1,
  app: { name: 'Zwaailicht', bundleId: 'com.ocho.zwaailicht' },
  screens: [
    { id: 'NearbyList', title: 'Nearby', states: [{ id: 'live', title: 'Live incidents' }, { id: 'empty', title: 'Nothing nearby' }] },
    { id: 'IncidentDetail', title: 'Incident', states: [{ id: 'live', title: 'Live', preview: { file: 'Zwaailicht/Previews.swift', name: 'Incident detail' } }] },
  ],
  transitions: [{ from: 'NearbyList', element: 'NearbySheet.incidentRow.*', to: 'IncidentDetail' }],
  flows: [{ id: 'open-incident', title: 'Open an incident', steps: [{ screen: 'NearbyList', state: 'live' }, { screen: 'IncidentDetail', tap: 'NearbySheet.incidentRow.*' }] }],
};

/** A small but complete story: a lane, a turn that changes a screen, a comment, the agent's reply. */
function story(): LogEntry[] {
  const ops: [Actor, Op][] = [
    [system, { type: 'lane.registered', lane: { id: 'lane_1', title: 'zwaailicht', platform: 'ios', repoRoot: '/repo', branch: 'avec/canvas', owner: 'p_jip', agent: 'claude', createdAt: 0 } }],
    [system, { type: 'map.updated', laneId: 'lane_1', map }],
    [system, { type: 'version.created', version: { id: 'v1', laneId: 'lane_1', n: 1, kind: 'commit', tree: 't1', files: [], summary: 'Start', createdAt: 0 } }],
    [system, { type: 'frame.captured', frame: frame('f1', 'v1', 'live') }],
    [claude, { type: 'turn.started', turnId: 'turn_1', laneId: 'lane_1', sessionId: 's1' }],
    [claude, { type: 'file.changed', laneId: 'lane_1', sessionId: 's1', path: 'ios/Zwaailicht/Views/IncidentDetail.swift', tool: 'Edit' }],
    [claude, { type: 'file.changed', laneId: 'lane_1', sessionId: 's1', path: 'ios/Zwaailicht/Views/IncidentDetail.swift', tool: 'Edit' }],
    [system, { type: 'version.created', version: { id: 'v2', laneId: 'lane_1', n: 2, kind: 'turn', tree: 't2', sessionId: 's1', turnId: 'turn_1', files: [{ path: 'ios/Zwaailicht/Views/IncidentDetail.swift', status: 'M', source: 'tool' }], summary: 'Made the pill blue.', createdAt: 0 } }],
    [claude, { type: 'turn.ended', laneId: 'lane_1', sessionId: 's1', versionId: 'v2', summary: 'Made the pill blue.' }],
    [system, { type: 'frame.captured', frame: { ...frame('f2', 'v2', 'live'), change: { fromFrameId: 'f1', boxes: [{ x: 80, y: 80, width: 180, height: 30 }], ratio: 0.01 } } }],
    [jip, { type: 'thread.opened', thread: { id: 'th1', anchor: { laneId: 'lane_1', screenId: 'IncidentDetail', stateId: 'live', element: 'SheetHeader.backButton' }, status: 'open', versionId: 'v2', createdAt: 0 },
      comment: { id: 'c1', threadId: 'th1', author: jip, text: '@claude make this larger', mentions: parseMentions('@claude make this larger'), createdAt: 0 } }],
    [claude, { type: 'comment.delivered', commentId: 'c1', sessionId: 's1' }],
    [claude, { type: 'comment.added', comment: { id: 'c2', threadId: 'th1', author: claude, text: 'Back button is now 52 pt.', mentions: [], reply: { status: 'done', turnId: 'turn_1' }, createdAt: 0 } }],
    [jip, { type: 'thread.resolved', threadId: 'th1' }],
    [jip, { type: 'stroke.added', stroke: { id: 'st1', anchor: { laneId: 'lane_1', screenId: 'IncidentDetail' }, points: [[1, 2, 0.5], [3, 4, 0.6]], color: '#ff3b30', width: 3, author: jip, createdAt: 0 } }],
  ];
  return ops.map(([actor, op], i) => ({ seq: i + 1, at: 1_000 + i, actor, op }));
}

test('replaying a log twice gives the same state', () => {
  const a = replay(story());
  const b = replay(story());
  assert.deepEqual(a, b);
  // And the state survives storage: entries read back from JSON replay to the same thing.
  assert.deepEqual(replay(JSON.parse(JSON.stringify(story()))), a);
});

test('the story ends in the state you would expect', () => {
  const s = replay(story());
  assert.equal(s.seq, 15);
  assert.equal(s.delivered.c1?.sessionId, 's1');
  assert.deepEqual(s.laneVersions.lane_1, ['v1', 'v2']);
  assert.deepEqual(currentFrames(s, 'lane_1').map((f) => f.id), ['f2'], 'the newer frame of the same subject replaces the older one');
  assert.equal(s.frames.f1?.id, 'f1', 'the older frame is kept for before and after');
  assert.deepEqual(s.turns.turn_1?.touched, ['ios/Zwaailicht/Views/IncidentDetail.swift'], 'a file edited twice is listed once');
  assert.equal(s.turns.turn_1?.versionId, 'v2');
  assert.equal(s.running.s1, undefined, 'the turn is over');
  assert.equal(s.threads.th1?.status, 'resolved');
  assert.deepEqual(commentsOf(s, 'th1').map((c) => c.id), ['c1', 'c2']);
  assert.equal(s.activity.lane_1?.text, 'Made the pill blue.');
  assert.equal(Object.keys(s.strokes).length, 1);
});

test('a gap in the log is refused, not skipped', () => {
  const entries = story();
  const state = replay(entries.slice(0, 3));
  assert.throws(() => apply(state, entries[4]!), LogGapError);
  assert.equal(state.seq, 3, 'state is untouched by the refused entry');
});

test('an op this version does not know is skipped, and the log goes on', () => {
  const state = emptyState();
  apply(state, { seq: 1, at: 0, actor: system, op: { type: 'something.new' } as unknown as Op });
  assert.equal(state.seq, 1);
});

test('frames line up across versions by what they show', () => {
  assert.equal(subjectKey({ screenId: 'IncidentDetail', stateId: 'live' }), 'screen:IncidentDetail/live');
  assert.equal(subjectKey({ screenId: 'IncidentDetail' }), 'screen:IncidentDetail');
  assert.equal(subjectKey({ screenId: 'IncidentDetail', flowId: 'open-incident', stepIndex: 1 }), 'flow:open-incident#1');
});

test('a person may comment and draw, and may never post as an agent or drive a lane', () => {
  const [, , , , started, , , , , , opened, delivered, reply, resolved, stroke] = story().map((e) => e.op);
  assert.equal(mayPropose(opened!), true);
  assert.equal(mayPropose(resolved!), true);
  assert.equal(mayPropose(stroke!), true);
  assert.equal(mayPropose(reply!), false, 'an agent reply cannot come from a canvas');
  assert.equal(mayPropose(started!), false);
  assert.equal(mayPropose(delivered!), false, 'a canvas cannot claim an agent has seen something');
});

test('tags: agents, people, and things that only look like tags', () => {
  assert.deepEqual(parseMentions('@claude can you fix this? cc @jip'), [{ kind: 'agent', agent: 'claude' }, { kind: 'person', handle: 'jip' }]);
  assert.deepEqual(parseMentions('mail me at jip@example.com'), [], 'an email address is not a tag');
  assert.deepEqual(parseMentions('run `@claude` later'), [], 'text in code is not a tag');
  assert.deepEqual(parseMentions('(@Codex) and @codex again'), [{ kind: 'agent', agent: 'codex' }], 'case does not matter, and one tag counts once');
  assert.deepEqual(taggedAgents(parseMentions('just a note for people')), [], 'no tag means no agent starts');
  assert.deepEqual(taggedAgents(parseMentions('@jip @claude')), ['claude']);
});

test('an agent reply is one line, however long the agent writes', () => {
  assert.equal(capReply('  Done.\n\nThe pill is blue now.  '), 'Done. The pill is blue now.');
  const long = capReply('word '.repeat(100));
  assert.ok([...long].length <= replyLimit);
  assert.ok(long.endsWith('…'));
  assert.ok(!long.includes('\n'));
  assert.ok([...capReply('x'.repeat(500))].length === replyLimit, 'one unbroken word is still cut');
});

test('the screen map is checked in plain words', () => {
  assert.deepEqual(validateMap(map), []);
  assert.deepEqual(validateMap(JSON.parse(JSON.stringify(map))), []);
  assert.deepEqual(validateMap('nope'), ['The map must be a JSON object.']);
  const broken = structuredClone(map);
  broken.transitions[0]!.to = 'Nowhere';
  broken.flows[0]!.steps[1]!.tap = undefined;
  broken.screens[0]!.states = [];
  const problems = validateMap(broken);
  assert.ok(problems.some((p) => p.includes('"Nowhere", which is not a screen')));
  assert.ok(problems.some((p) => p.includes('needs the "tap"')));
  assert.ok(problems.some((p) => p.includes('needs at least one state')));
  assert.equal(matchesElement('NearbySheet.incidentRow.*', 'NearbySheet.incidentRow.599c'), true);
  assert.equal(matchesElement('NearbySheet.menuButton', 'NearbySheet.menuButtonX'), false);
});

test('messages from a canvas are parsed strictly', () => {
  assert.deepEqual(parseClientMessage('{"t":"hello","canvasId":"local","since":0}'), { t: 'hello', canvasId: 'local', since: 0 });
  assert.equal(parseClientMessage('{"t":"hello","canvasId":"local","since":-1}'), null);
  assert.equal(parseClientMessage('{"t":"propose","id":"1"}'), null);
  assert.equal(parseClientMessage('not json'), null);
  assert.equal(parseClientMessage('{"t":"exec","command":"rm -rf /"}'), null);
  assert.deepEqual(parseServerMessage('{"t":"ack","id":"p1","seq":7}'), { t: 'ack', id: 'p1', seq: 7 });
  assert.equal(parseServerMessage('{"t":"entries","entries":[{"seq":"1"}]}'), null);
  assert.deepEqual(parseServerMessage('{"t":"listening","lanes":["lane_1"]}'), { t: 'listening', lanes: ['lane_1'] });
  assert.equal(parseServerMessage('{"t":"listening","lanes":[1]}'), null);
});

test('a stopped simulator is said to the owner’s pages in a checked message', () => {
  assert.deepEqual(parseServerMessage(JSON.stringify({ t: 'simulatorStopped', laneId: 'l_1', stopped: true })), { t: 'simulatorStopped', laneId: 'l_1', stopped: true });
  assert.deepEqual(parseServerMessage(JSON.stringify({ t: 'simulatorStopped', laneId: 'l_1', stopped: false })), { t: 'simulatorStopped', laneId: 'l_1', stopped: false });
  assert.equal(parseServerMessage(JSON.stringify({ t: 'simulatorStopped', laneId: 'l_1', stopped: 'yes' })), null);
  assert.equal(parseServerMessage(JSON.stringify({ t: 'simulatorStopped', laneId: 'x'.repeat(201), stopped: true })), null);
});

test('a Mac’s hello may say its Avec version; one the room cannot read is left out, the Mac still welcome', () => {
  assert.deepEqual(parseClientMessage(JSON.stringify({ t: 'host', canvasId: 'c', have: 3, version: '0.5.3' })), { t: 'host', canvasId: 'c', have: 3, version: '0.5.3' });
  assert.deepEqual(parseClientMessage(JSON.stringify({ t: 'host', canvasId: 'c', have: 3 })), { t: 'host', canvasId: 'c', have: 3 }, 'an older Mac says none');
  for (const version of ['<b>1.0.0</b>', '1.0', 'x'.repeat(41), 5, '1.2.3-' + 'a'.repeat(30)])
    assert.deepEqual(parseClientMessage(JSON.stringify({ t: 'host', canvasId: 'c', have: 0, version })), { t: 'host', canvasId: 'c', have: 0 });
  assert.equal(avecVersion('0.6.0-beta.1'), '0.6.0-beta.1');
});
