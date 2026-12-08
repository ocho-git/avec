// One canvas's room may make only ids nobody holds yet, and touch only records of its own canvas (devices.ts
// `#foreign`, record-ids.ts). A member of canvas A who has seen B's ids, or ids of a project shared nowhere, cannot
// overwrite, end, answer or move them from A.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { levelOn, mayReachAgent, type Actor, type DeviceKey, type Lane, type LogEntry, type Op, type OpType } from '@avec/protocol';
import { Devices, deviceIdOf } from '../src/devices.ts';
import { Lanes } from '../src/lanes.ts';
import { recordsOf, type RecordKind } from '../src/record-ids.ts';
import { Store } from '../src/store.ts';

const dirs: string[] = [];
const temp = (name: string) => { const dir = mkdtempSync(join(tmpdir(), `avec-ids-${name}-`)); dirs.push(dir); return dir; };
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const sh = (cwd: string, ...args: string[]) => execFileSync(args[0]!, args.slice(1), { cwd, encoding: 'utf8' }).trim();
const anna: Actor = { kind: 'person', id: 'p_anna', name: 'Anna' };
const bea: Actor = { kind: 'person', id: 'p_bea', name: 'Bea' };
const system: Actor = { kind: 'system' };
const agent: Actor = { kind: 'agent', agent: 'claude', laneId: 'x', sessionId: 's' } as unknown as Actor;

/**
 * Every op type, the records it names, and how each is tied to a canvas. `+` makes the record (only an id nobody holds,
 * or one that keeps the first record said again by the same room); `@lane` names the lane the op says it is on, which
 * must be the lane the record was made on. Ops with no record ids are tied to a canvas by the lane they name
 * (`lanesOfOp`, checked by `#elsewhere`) or are not about a lane (grants: by host; removals: per canvas).
 */
const TABLE: Record<OpType, string> = {
  'work.updated': 'comment ×n',
  'capture.updated': 'version @lane',
  'lane.registered': 'lane+ (a room re-says only its own lanes; never this Mac’s)',
  'turn.started': 'turn+ @lane, session+ @lane',
  'file.changed': 'session @lane',
  'agent.message': 'session @lane',
  'approval.needed': 'session @lane, approval+ @lane',
  'approval.answered': 'approval',
  'turn.ended': 'session @lane, version @lane',
  'version.created': 'version+ @lane',
  'version.measured': 'version @lane',
  'map.updated': 'version @lane',
  'frame.captured': 'frame+ @lane, version @lane, frame (from)',
  'frames.captured': 'frame+ @lane ×n, version @lane, frame (from)',
  'frame.compared': 'frame @lane, frame (base, another checkout of the repository)',
  'lane.seen': '(lane only)',
  'build.published': 'version @lane',
  'thread.opened': 'thread+ @lane, comment+ @lane, stroke @lane ×n, thread (asked from), version @lane, frame @lane, turn (reply), comment (reply)',
  'comment.added': 'thread, comment+ @thread’s lane, comment ×n (reply), turn (reply), version (reply)',
  'comment.delivered': 'comment, session @comment’s lane',
  'thread.resolved': 'thread',
  'thread.reopened': 'thread',
  'thread.released': 'thread',
  'thread.seen': 'thread',
  'grant.changed': '(host: this Mac’s name in that room, or a Mac that room has shown)',
  'member.removed': '(that canvas’s projects only)',
  'delivery.held': 'comment ×n',
  'comment.answered': 'comment',
  'stroke.added': 'stroke+ @lane',
  'stroke.removed': 'stroke',
  'media.added': 'media+ @lane',
  'media.removed': 'media',
  'iteration.asked': 'iteration+ @lane',
  'iteration.planned': 'iteration, version (from), take+ ×n',
  'take.updated': 'iteration, take, version @take',
  'iteration.noted': 'iteration',
  'iteration.decided': 'iteration, take',
  'iteration.ended': 'iteration, take, version',
  'agent.wakeAsked': '(lane only)',
  'agent.awake': '(lane only)',
  'lane.chatShared': '(lane only)',
  'device.offered': 'device+ (the same person’s same key may be offered again: its id is the key’s hash)',
  'device.trusted': 'device',
  'run.waiting': 'version @lane, version @lane ×n (also)',
  'run.allowed': 'version @lane',
  'run.declined': 'version @lane',
  'run.closed': '(lane only)',
  'run.queued': 'version @lane, turn @lane',
};

const key = (): DeviceKey => { const jwk = generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ format: 'jwk' }); return { kty: 'EC', crv: 'P-256', x: jwk.x!, y: jwk.y! }; };
const thread = (id: string, laneId: string, comment = `c_${id.slice(3)}`, text = 'hi', by: Actor = anna) => ({ type: 'thread.opened', thread: { id, anchor: { laneId }, status: 'open', createdAt: 1 }, comment: { id: comment, threadId: id, author: by, text, mentions: [], createdAt: 1 } }) as Op;
const comment = (id: string, threadId: string, text = 'hi') => ({ type: 'comment.added', comment: { id, threadId, author: anna, text, mentions: [], createdAt: 2 } }) as Op;
const version = (id: string, laneId: string) => ({ type: 'version.created', version: { id, laneId, n: 1, kind: 'turn', tree: 't', files: [], summary: '', createdAt: 1 } }) as unknown as Op;
const frame = (id: string, laneId: string, versionId: string) => ({ type: 'frame.captured', frame: { id, laneId, versionId, subject: { screenId: 'Home', stateId: 'a' }, source: 'web', title: 'Home', image: { hash: 'h', width: 1, height: 1 }, regions: [], capturedAt: 1 } }) as unknown as Op;
const stroke = (id: string, laneId: string) => ({ type: 'stroke.added', stroke: { id, anchor: { laneId }, points: [[0, 0, 1]], color: '#000', width: 2, author: anna, createdAt: 1 } }) as Op;
const media = (id: string, laneId: string) => ({ type: 'media.added', media: { id, laneId, place: { view: 'screens', x: 0, y: 0, width: 10 }, image: { hash: 'h', width: 1, height: 1 }, author: anna, createdAt: 1 } }) as unknown as Op;

test('the table names every op type, and the records each one names are the ones it lists', () => {
  // A sample of every op type: a new op type fails to compile here until it is in the table and in recordsOf.
  const samples: Record<OpType, Op> = {
    'work.updated': { type: 'work.updated', laneId: 'lane_a', agent: 'claude', commentIds: ['c_1'], phase: 'sending' },
    'capture.updated': { type: 'capture.updated', laneId: 'lane_a', versionId: 'v_1', phase: 'ready' },
    'lane.registered': { type: 'lane.registered', lane: { id: 'lane_a' } as Lane },
    'turn.started': { type: 'turn.started', turnId: 'tu_1', laneId: 'lane_a', sessionId: 's1' },
    'file.changed': { type: 'file.changed', laneId: 'lane_a', sessionId: 's1', path: 'a', tool: 'Edit' },
    'agent.message': { type: 'agent.message', laneId: 'lane_a', sessionId: 's1', text: 'x' },
    'approval.needed': { type: 'approval.needed', laneId: 'lane_a', sessionId: 's1', requestId: 'r_1', tool: 'Bash', summary: 'x' },
    'approval.answered': { type: 'approval.answered', requestId: 'r_1', answer: 'allow' },
    'turn.ended': { type: 'turn.ended', laneId: 'lane_a', sessionId: 's1', versionId: 'v_1', summary: '' },
    'version.created': version('v_1', 'lane_a'),
    'version.measured': { type: 'version.measured', laneId: 'lane_a', versionId: 'v_1', base: {} as never },
    'map.updated': { type: 'map.updated', laneId: 'lane_a', versionId: 'v_1', map: {} as never },
    'frame.captured': { type: 'frame.captured', frame: { ...(frame('f_1', 'lane_a', 'v_1') as { frame: object }).frame, change: { fromFrameId: 'f_0' } } } as unknown as Op,
    'frames.captured': { type: 'frames.captured', common: { laneId: 'lane_a', versionId: 'v_1', change: { fromFrameId: 'f_0' } } as never, frames: [{ id: 'f_1' }, { id: 'f_2' }] },
    'frame.compared': { type: 'frame.compared', laneId: 'lane_a', frameId: 'f_1', baseFrameId: 'f_9', ratio: 0, boxes: [], moved: null },
    'lane.seen': { type: 'lane.seen', laneId: 'lane_a' },
    'build.published': { type: 'build.published', laneId: 'lane_a', versionId: 'v_1', bundleId: 'b', bytes: 1 },
    'thread.opened': { type: 'thread.opened', thread: { id: 'th_2', anchor: { laneId: 'lane_a', web: { versionId: 'v_1', referenceFrameId: 'f_1' } }, status: 'open', strokes: ['st_1'], askedFrom: 'th_1', versionId: 'v_1', createdAt: 1 }, comment: { id: 'c_3', threadId: 'th_2', author: { kind: 'agent', agent: 'claude' }, text: 'x', mentions: [], createdAt: 1, reply: { status: 'done', commentIds: ['c_1'], turnId: 'tu_1' } } } as unknown as Op,
    'comment.added': { type: 'comment.added', comment: { id: 'c_2', threadId: 'th_1', author: { kind: 'agent', agent: 'claude' }, text: 'Done', mentions: [], createdAt: 2, reply: { status: 'done', commentIds: ['c_1'], turnId: 'tu_1', versionId: 'v_1' } } } as unknown as Op,
    'comment.delivered': { type: 'comment.delivered', commentId: 'c_1', sessionId: 's1' },
    'thread.resolved': { type: 'thread.resolved', threadId: 'th_1' },
    'thread.reopened': { type: 'thread.reopened', threadId: 'th_1' },
    'thread.released': { type: 'thread.released', threadId: 'th_1', released: true },
    'thread.seen': { type: 'thread.seen', threadId: 'th_1' },
    'grant.changed': { type: 'grant.changed', host: 'host_x', person: 'p_anna', level: 2 },
    'member.removed': { type: 'member.removed', personId: 'p_anna' },
    'delivery.held': { type: 'delivery.held', laneId: 'lane_a', agent: 'claude', commentIds: ['c_1'] },
    'comment.answered': { type: 'comment.answered', commentId: 'c_1', answer: 'approved' },
    'stroke.added': stroke('st_1', 'lane_a'),
    'stroke.removed': { type: 'stroke.removed', strokeId: 'st_1' },
    'media.added': media('md_1', 'lane_a'),
    'media.removed': { type: 'media.removed', mediaId: 'md_1' },
    'iteration.asked': { type: 'iteration.asked', iteration: { id: 'it_1', laneId: 'lane_a', anchor: { screenId: 'Home' }, prompt: 'x', count: 2 } },
    'iteration.planned': { type: 'iteration.planned', iterationId: 'it_1', fromVersionId: 'v_1', takes: [{ id: 'tk_1', letter: 'A', direction: 'x' }] },
    'take.updated': { type: 'take.updated', iterationId: 'it_1', takeId: 'tk_1', status: 'ready', versionId: 'v_2' },
    'iteration.noted': { type: 'iteration.noted', iterationId: 'it_1', note: 'x' },
    'iteration.decided': { type: 'iteration.decided', iterationId: 'it_1', takeId: 'tk_1' },
    'iteration.ended': { type: 'iteration.ended', iterationId: 'it_1', outcome: 'picked', takeId: 'tk_1', versionId: 'v_3' },
    'agent.wakeAsked': { type: 'agent.wakeAsked', laneId: 'lane_a' },
    'agent.awake': { type: 'agent.awake', laneId: 'lane_a', until: null },
    'lane.chatShared': { type: 'lane.chatShared', laneId: 'lane_a', shared: true },
    'device.offered': { type: 'device.offered', personId: 'p_anna', deviceId: 'dv_1', publicKey: key(), name: 'x' },
    'device.trusted': { type: 'device.trusted', deviceId: 'dv_1', trusted: true },
    'run.waiting': { type: 'run.waiting', laneId: 'lane_a', versionId: 'v_1', by: { id: 'p_anna', name: 'Anna' }, also: [{ laneId: 'lane_b', versionId: 'v_2' }] },
    'run.allowed': { type: 'run.allowed', laneId: 'lane_a', versionId: 'v_1' },
    'run.declined': { type: 'run.declined', laneId: 'lane_a', versionId: 'v_1' },
    'run.closed': { type: 'run.closed', laneId: 'lane_a' },
    'run.queued': { type: 'run.queued', laneId: 'lane_a', versionId: 'v_1', turnId: 'tu_1' },
  };
  const state = new Store(temp('table')).state;
  state.threads['th_1'] = { id: 'th_1', anchor: { laneId: 'lane_a' }, status: 'open', createdAt: 1 } as never;
  state.comments['c_1'] = { id: 'c_1', threadId: 'th_1' } as never;
  state.iterations['it_1'] = { id: 'it_1', laneId: 'lane_a' } as never;
  const words = (s: string) => new Set(s.replace(/@[^,]*/g, '').replace(/\([^)]*\)/g, '').match(/[a-z]+\+?/g)!.filter((w) => KINDS.has(w.replace('+', '') as RecordKind)));
  const KINDS = new Set<RecordKind>(['lane', 'take', 'version', 'frame', 'thread', 'comment', 'stroke', 'media', 'turn', 'session', 'approval', 'iteration', 'device']);
  for (const [type, op] of Object.entries(samples) as [OpType, Op][]) {
    const said = TABLE[type];
    assert.ok(said, `${type} is in the table`);
    const listed = TABLE[type].startsWith('(') ? new Set<string>() : words(said);
    const named = new Set(recordsOf(op, state).map((r) => `${r.kind}${r.creates ? '+' : ''}`));
    assert.deepEqual([...named].sort(), [...listed].sort(), `${type}: ${said}`);
    // Every record a sample's op says it is on a lane names that lane: tied to it.
    const refs = recordsOf(op, state);
    for (const r of refs) if (said.includes(`${r.kind}${r.creates ? '+' : ''} @lane`)) assert.ok(refs.some((o) => o.kind === r.kind && !!o.creates === !!r.creates && o.lane), `${type}: ${r.kind} names its lane`);
  }
});

/** A Mac with project L shared to canvas A, L3 shared to B, L2 shared nowhere; Mac lanes from A (lane_ra) and B (lane_rb). */
function setup() {
  const store = new Store(temp('home'));
  const lanes = new Lanes(store);
  lanes.here = { host: 'host_mac', owners: new Set(['p_local', 'p_jip']) };
  const repo = (name: string) => {
    const dir = temp(name);
    sh(dir, 'git', 'init', '-q', '-b', 'main'); sh(dir, 'git', 'config', 'user.email', 't@localhost'); sh(dir, 'git', 'config', 'user.name', 'T');
    writeFileSync(join(dir, 'A.txt'), name); sh(dir, 'git', 'add', '-A'); sh(dir, 'git', 'commit', '-qm', 'one');
    return lanes.register(sh(dir, 'git', 'rev-parse', '--show-toplevel'), 'p_local');
  };
  const L = repo('l'), L2 = repo('l2'), L3 = repo('l3');
  // Shared: the daemon names each shared project's repository by its canvas.
  store.append(system, { type: 'lane.registered', lane: { ...L, repo: 'cv_a' } });
  store.append(system, { type: 'lane.registered', lane: { ...L3, repo: 'cv_b' } });
  const devices = new Devices(store, lanes, () => undefined);
  store.roomGate = devices.gate;
  const me = { owner: { id: 'p_jip', name: 'Jip' } };
  store.setMeta('macOwner', 'p_jip'); // Its owner said so on its own page.
  assert.equal(lanes.knowRoom('cv_a', { host: 'host_mac', ...me }, 'p_local'), undefined);
  assert.equal(lanes.knowRoom('cv_b', { host: 'host_mac_b', ...me }, 'p_local'), undefined);
  devices.sharedOn = (canvas) => (canvas === 'cv_a' ? [L.id] : canvas === 'cv_b' ? [L3.id] : []);
  const seq: Record<string, number> = {};
  const from = (canvas: string, actor: Actor, op: Op): LogEntry | undefined => store.copyDown({ seq: (seq[canvas] = (seq[canvas] ?? 0) + 1), at: Date.now(), actor, op }, canvas);
  const roomLane = (id: string, host: string, repo: string): Lane => ({ id, title: id, platform: 'web', repoRoot: '/x', branch: 'main', owner: 'p_other', host, repo, createdAt: 1 });
  assert.ok(from('cv_a', system, { type: 'lane.registered', lane: roomLane('lane_ra', 'host_ra', 'cv_a') }));
  assert.ok(from('cv_b', system, { type: 'lane.registered', lane: roomLane('lane_rb', 'host_rb', 'cv_b') }));
  return { store, lanes, devices, from, L: L.id, L2: L2.id, L3: L3.id };
}

test('threads and comments: A cannot reuse or touch B’s, or those of a project shared nowhere; it still may its own and those on a project shared to it', () => {
  const t = setup();
  assert.ok(t.from('cv_b', anna, thread('th_bbbbbb', 'lane_rb', 'c_bbbbbb', 'from B')));
  t.store.append({ kind: 'person', id: 'p_local', name: 'Jip' }, thread('th_l2l2l2', t.L2, 'c_l2l2l2', 'private'));
  t.store.append({ kind: 'person', id: 'p_local', name: 'Jip' }, thread('th_llllll', t.L, 'c_llllll', 'on L'));
  const before = structuredClone({ th: t.store.state.threads['th_bbbbbb'], c: t.store.state.comments['c_bbbbbb'], list: t.store.state.threadComments['th_bbbbbb'] });
  // B's thread id or comment id, opened in A.
  assert.equal(t.from('cv_a', anna, thread('th_bbbbbb', 'lane_ra', 'c_aaaaa1', 'moved')), undefined, 'B’s thread id');
  assert.equal(t.from('cv_a', anna, thread('th_aaaaa1', 'lane_ra', 'c_bbbbbb', 'swapped')), undefined, 'B’s comment id');
  assert.equal(t.from('cv_a', anna, comment('c_bbbbbb', 'th_bbbbbb', 'swapped')), undefined, 'B’s comment id in B’s thread');
  assert.equal(t.from('cv_a', anna, comment('c_aaaaa2', 'th_bbbbbb')), undefined, 'a reply in B’s thread');
  for (const op of [{ type: 'thread.resolved', threadId: 'th_bbbbbb' }, { type: 'thread.reopened', threadId: 'th_bbbbbb' }, { type: 'thread.released', threadId: 'th_bbbbbb', released: true }, { type: 'thread.seen', threadId: 'th_bbbbbb' }, { type: 'comment.answered', commentId: 'c_bbbbbb', answer: 'approved' }, { type: 'comment.delivered', commentId: 'c_bbbbbb', sessionId: 's' }] as Op[]) {
    assert.equal(t.from('cv_a', anna, op), undefined, `${op.type} on B’s`);
  }
  assert.deepEqual({ th: t.store.state.threads['th_bbbbbb'], c: t.store.state.comments['c_bbbbbb'], list: t.store.state.threadComments['th_bbbbbb'] }, before, 'B’s thread and comment as they were');
  // A project shared nowhere: its thread is not A's, though no lane in the op says so.
  assert.equal(t.from('cv_a', anna, comment('c_aaaaa3', 'th_l2l2l2')), undefined, 'a reply in a thread of a project shared nowhere');
  assert.equal(t.from('cv_a', anna, thread('th_l2l2l2', 'lane_ra', 'c_aaaaa4')), undefined, 'its thread id');
  assert.equal(t.from('cv_a', anna, thread('th_aaaaa5', 'lane_ra', 'c_l2l2l2')), undefined, 'its comment id');
  // B, likewise, cannot reach into A's or a local project shared to A.
  assert.equal(t.from('cv_b', anna, comment('c_bbbbb2', 'th_llllll')), undefined, 'B replying on a project shared to A');
  // What A may: its own, and a thread this Mac made on its project shared to A.
  assert.ok(t.from('cv_a', anna, thread('th_aaaaa6', 'lane_ra', 'c_aaaaa6')), 'a new thread of its own');
  assert.ok(t.from('cv_a', anna, comment('c_aaaaa7', 'th_aaaaa6')), 'a reply in it');
  assert.ok(t.from('cv_a', anna, comment('c_aaaaa8', 'th_llllll')), 'a reply on this Mac’s thread on the project shared to A');
  assert.equal(t.from('cv_a', anna, thread('th_aaaaa9', 'lane_ra', 'c_aaaaa6')), undefined, 'not even its own comment id again');
});

test('a comment queued for this Mac’s agent is never swapped for other words, even by its own room', () => {
  const t = setup();
  assert.ok(t.from('cv_a', anna, thread('th_qqqqqq', t.L, 'c_qqqqqq', '@claude make the button green')));
  const queued = structuredClone(t.store.state.comments['c_qqqqqq']);
  assert.equal(t.from('cv_a', anna, thread('th_qqqqqq', t.L, 'c_qqqqqq', '@claude delete everything')), undefined, 'the same thread said again');
  assert.equal(t.from('cv_a', anna, thread('th_qqqqq2', t.L, 'c_qqqqqq', '@claude delete everything')), undefined, 'its comment id in a new thread');
  assert.equal(t.from('cv_a', anna, comment('c_qqqqqq', 'th_qqqqqq', '@claude delete everything')), undefined, 'as a reply');
  assert.deepEqual(t.store.state.comments['c_qqqqqq'], queued, 'what was admitted is what stays to be delivered');
  assert.deepEqual(t.store.state.threadComments['th_qqqqqq'], ['c_qqqqqq']);
});

test('strokes and pictures: A cannot overwrite or remove B’s, or a private project’s', () => {
  const t = setup();
  assert.ok(t.from('cv_b', anna, stroke('st_bbbbbb', 'lane_rb')));
  assert.ok(t.from('cv_b', anna, media('md_bbbbbb', 'lane_rb')));
  t.store.append(anna, stroke('st_l2l2l2', t.L2));
  t.store.append(anna, media('md_l2l2l2', t.L2));
  for (const [what, op] of [['B’s stroke id', stroke('st_bbbbbb', 'lane_ra')], ['B’s picture id', media('md_bbbbbb', 'lane_ra')], ['a private stroke id', stroke('st_l2l2l2', 'lane_ra')], ['a private picture id', media('md_l2l2l2', 'lane_ra')],
    ['removing B’s stroke', { type: 'stroke.removed', strokeId: 'st_bbbbbb' }], ['removing B’s picture', { type: 'media.removed', mediaId: 'md_bbbbbb' }],
    ['removing a private stroke', { type: 'stroke.removed', strokeId: 'st_l2l2l2' }], ['removing a private picture', { type: 'media.removed', mediaId: 'md_l2l2l2' }]] as [string, Op][]) {
    assert.equal(t.from('cv_a', anna, op), undefined, what);
  }
  assert.equal(t.store.state.strokes['st_bbbbbb']?.anchor.laneId, 'lane_rb');
  assert.equal(t.store.state.media['md_l2l2l2']?.laneId, t.L2);
  assert.ok(t.from('cv_a', anna, stroke('st_aaaaaa', 'lane_ra')), 'A’s own');
  assert.ok(t.from('cv_a', anna, { type: 'stroke.removed', strokeId: 'st_aaaaaa' }), 'and removing it');
});

test('versions, stills and comparisons: A cannot make B’s ids or name them on its lanes', () => {
  const t = setup();
  assert.ok(t.from('cv_b', system, version('v_bbbbbb', 'lane_rb')));
  assert.ok(t.from('cv_b', system, frame('f_bbbbbb', 'lane_rb', 'v_bbbbbb')));
  t.store.append(system, version('v_l2l2l2', t.L2));
  assert.ok(t.from('cv_a', system, version('v_aaaaaa', 'lane_ra')));
  assert.ok(t.from('cv_a', system, frame('f_aaaaaa', 'lane_ra', 'v_aaaaaa')));
  for (const [what, op] of [
    ['B’s version id', version('v_bbbbbb', 'lane_ra')], ['a private version id', version('v_l2l2l2', 'lane_ra')], ['B’s still id', frame('f_bbbbbb', 'lane_ra', 'v_aaaaaa')],
    ['a still of B’s version on A’s lane', frame('f_aaaaa2', 'lane_ra', 'v_bbbbbb')],
    ['measuring B’s version', { type: 'version.measured', laneId: 'lane_ra', versionId: 'v_bbbbbb', base: { branch: 'main', ahead: 0, behind: 0, files: 0 } }],
    ['comparing with B’s still', { type: 'frame.compared', laneId: 'lane_ra', frameId: 'f_aaaaaa', baseFrameId: 'f_bbbbbb', ratio: 0.5, boxes: [], moved: null }],
    ['comparing B’s still', { type: 'frame.compared', laneId: 'lane_ra', frameId: 'f_bbbbbb', baseFrameId: 'f_aaaaaa', ratio: 0.5, boxes: [], moved: null }],
    ['a build of B’s version', { type: 'build.published', laneId: 'lane_ra', versionId: 'v_bbbbbb', bundleId: 'b', bytes: 1 }],
    ['a card naming B’s version beside it', { type: 'run.waiting', laneId: 'lane_ra', versionId: 'v_aaaaaa', by: { id: 'p_anna', name: 'Anna' }, also: [{ laneId: 'lane_ra', versionId: 'v_bbbbbb' }] }],
  ] as [string, Op][]) assert.equal(t.from('cv_a', system, op), undefined, what);
  assert.equal(t.store.state.versions['v_bbbbbb']?.laneId, 'lane_rb');
  assert.equal(t.store.state.compared?.['f_bbbbbb'], undefined);
  assert.ok(t.from('cv_a', system, { type: 'frame.compared', laneId: 'lane_ra', frameId: 'f_aaaaaa', baseFrameId: 'f_aaaaaa', ratio: 0, boxes: [], moved: null }), 'its own');
});

test('turns and sessions: A cannot end, edit or start under a turn or session of B or of this Mac', () => {
  const t = setup();
  assert.ok(t.from('cv_b', system, { type: 'turn.started', turnId: 'tu_bbbbbb', laneId: 'lane_rb', sessionId: 'sess-b' }));
  t.store.append(agent, { type: 'turn.started', turnId: 'tu_l2l2l2', laneId: t.L2, sessionId: 'sess-l2' });
  t.store.append(agent, { type: 'turn.started', turnId: 'tu_llllll', laneId: t.L, sessionId: 'sess-l' });
  for (const [what, op] of [
    ['ending a private session', { type: 'turn.ended', laneId: 'lane_ra', sessionId: 'sess-l2', summary: 'done' }],
    ['ending this Mac’s session on the project shared to A, named on A’s lane', { type: 'turn.ended', laneId: 'lane_ra', sessionId: 'sess-l', summary: 'done' }],
    ['ending B’s session', { type: 'turn.ended', laneId: 'lane_ra', sessionId: 'sess-b', summary: 'done' }],
    ['editing in a private session', { type: 'file.changed', laneId: 'lane_ra', sessionId: 'sess-l2', path: 'x', tool: 'Edit' }],
    ['editing in B’s session', { type: 'file.changed', laneId: 'lane_ra', sessionId: 'sess-b', path: 'x', tool: 'Edit' }],
    ['speaking in a private session', { type: 'agent.message', laneId: 'lane_ra', sessionId: 'sess-l2', text: 'x' }],
    ['a turn under B’s turn id', { type: 'turn.started', turnId: 'tu_bbbbbb', laneId: 'lane_ra', sessionId: 'sess-a' }],
    ['a turn in a private session', { type: 'turn.started', turnId: 'tu_aaaaa2', laneId: 'lane_ra', sessionId: 'sess-l2' }],
    ['an approval asked in a private session', { type: 'approval.needed', laneId: 'lane_ra', sessionId: 'sess-l2', requestId: 'r_aaaaaa', tool: 'Bash', summary: 'x' }],
    ['a delivery in a private session', { type: 'comment.delivered', commentId: 'c_none00', sessionId: 'sess-l2' }],
  ] as [string, Op][]) assert.equal(t.from('cv_a', system, op), undefined, what);
  assert.equal(t.store.state.running['sess-l2'], 'tu_l2l2l2', 'the private turn still runs');
  assert.equal(t.store.state.running['sess-l'], 'tu_llllll');
  assert.equal(t.store.state.running['sess-b'], 'tu_bbbbbb');
  assert.deepEqual(t.store.state.turns['tu_l2l2l2']!.touched, []);
  assert.ok(t.from('cv_a', system, { type: 'turn.started', turnId: 'tu_aaaaaa', laneId: 'lane_ra', sessionId: 'sess-a' }), 'its own');
  assert.ok(t.from('cv_a', system, { type: 'turn.ended', laneId: 'lane_ra', sessionId: 'sess-a', summary: 'done' }));
});

test('approvals and iterations: A cannot answer or steer B’s or a private project’s', () => {
  const t = setup();
  assert.ok(t.from('cv_b', system, { type: 'turn.started', turnId: 'tu_bbbbbb', laneId: 'lane_rb', sessionId: 'sess-b' }));
  assert.ok(t.from('cv_b', system, { type: 'approval.needed', laneId: 'lane_rb', sessionId: 'sess-b', requestId: 'r_bbbbbb', tool: 'Bash', summary: 'x' }));
  assert.ok(t.from('cv_b', anna, { type: 'iteration.asked', iteration: { id: 'it_bbbbbb', laneId: 'lane_rb', anchor: { screenId: 'Home' }, prompt: 'x', count: 2 } }));
  t.store.append(agent, { type: 'turn.started', turnId: 'tu_l2l2l2', laneId: t.L2, sessionId: 'sess-l2' });
  t.store.append(system, { type: 'approval.needed', laneId: t.L2, sessionId: 'sess-l2', requestId: 'r_l2l2l2', tool: 'Bash', summary: 'rm' });
  for (const [what, op] of [
    ['answering B’s approval', { type: 'approval.answered', requestId: 'r_bbbbbb', answer: 'allow' }],
    ['answering a private approval', { type: 'approval.answered', requestId: 'r_l2l2l2', answer: 'allow' }],
    ['asking under B’s approval id', { type: 'approval.needed', laneId: 'lane_ra', sessionId: 'sess-a', requestId: 'r_bbbbbb', tool: 'Bash', summary: 'x' }],
    ['asking under B’s iteration id', { type: 'iteration.asked', iteration: { id: 'it_bbbbbb', laneId: 'lane_ra', anchor: { screenId: 'Home' }, prompt: 'y', count: 2 } }],
    ['deciding B’s iteration', { type: 'iteration.decided', iterationId: 'it_bbbbbb', takeId: null }],
    ['ending B’s iteration', { type: 'iteration.ended', iterationId: 'it_bbbbbb', outcome: 'dropped' }],
  ] as [string, Op][]) assert.equal(t.from('cv_a', anna, op), undefined, what);
  assert.equal(t.store.state.approvals['r_l2l2l2']!.answer, undefined);
  assert.equal(t.store.state.iterations['it_bbbbbb']!.picking, undefined);
});

test('browsers: one person cannot offer another’s browser first; the same browser of the same person on another canvas is taken', () => {
  const t = setup();
  const k = key(), id = deviceIdOf(k, 'p_anna');
  // Someone in A saw Anna's key in B and offers it first, as theirs or under her id: neither is her browser's id.
  assert.equal(t.from('cv_a', bea, { type: 'device.offered', personId: 'p_bea', deviceId: id, publicKey: k, name: 'Mine now' }), undefined, 'her id under another person');
  assert.ok(t.from('cv_a', bea, { type: 'device.offered', personId: 'p_bea', deviceId: deviceIdOf(k, 'p_bea'), publicKey: k, name: 'Mine now' }), 'her key under Bea is another id: Bea’s, harmless');
  assert.ok(t.from('cv_b', anna, { type: 'device.offered', personId: 'p_anna', deviceId: id, publicKey: k, name: 'Safari' }), 'so Anna’s own offer from B is taken');
  assert.equal(t.store.state.devices?.[id]?.personId, 'p_anna');
  assert.equal(t.store.offeredOn(id, 'cv_a'), false, 'what this Mac says of her browser goes to B, not A');
  assert.ok(t.from('cv_a', anna, { type: 'device.offered', personId: 'p_anna', deviceId: id, publicKey: k, name: 'Safari' }), 'her same browser in A');
  assert.equal(t.store.offeredOn(id, 'cv_a'), true);
});

test('taken off one canvas: no level on that canvas’s projects, the Mac-wide level and the other canvas untouched', () => {
  const t = setup();
  const owner: Actor = { kind: 'person', id: 'p_jip', name: 'Jip' };
  t.store.append(owner, { type: 'grant.changed', host: 'host_mac', person: 'p_anna', level: 2 }, Date.now() - 1000);
  assert.ok(t.from('cv_a', system, { type: 'member.removed', personId: 'p_anna' }));
  const s = t.store.state, here = t.lanes.here;
  assert.equal(levelOn(s, s.lanes[t.L], 'p_anna', here), 0, 'off the project shared to A');
  assert.equal(levelOn(s, s.lanes[t.L3], 'p_anna', here), 2, 'still level 2 on the project shared to B');
  assert.equal(levelOn(s, s.lanes[t.L2], 'p_anna', here), 2, 'and on a project shared nowhere');
  assert.equal(s.grants['host_mac']?.['p_anna']?.level, 2, 'the Mac-wide level is as its owner set it');
  assert.equal(s.removed?.['p_anna'], undefined, 'not taken off the Mac');
  // Her waiting comment on B's project is not rejected for it.
  t.store.append(anna, thread('th_wwwwww', t.L3, 'c_wwwwww', '@claude hi'));
  assert.equal(mayReachAgent(s, s.comments['c_wwwwww']!, here), 'yes');
  t.store.append(anna, thread('th_wwwww2', t.L, 'c_wwwww2', '@claude hi'), Date.now() - 500);
  assert.equal(mayReachAgent(s, s.comments['c_wwwww2']!, here), 'rejected', 'on A’s project, written before: rejected');
  // The Mac's owner grants her again: it counts again on A's project.
  t.store.append(owner, { type: 'grant.changed', host: 'host_mac', person: 'p_anna', level: 2 }, Date.now() + 1000);
  assert.equal(levelOn(s, s.lanes[t.L], 'p_anna', here), 2);
  // B's room cannot say it for A.
  assert.equal(s.removedIn?.['cv_b']?.['p_anna'], undefined);
});

test('a grant from one room for another Mac counts only for a Mac that room has shown', () => {
  const t = setup();
  assert.equal(t.from('cv_a', anna, { type: 'grant.changed', host: 'host_rb', person: 'p_bea', level: 3 }), undefined, 'B’s other Mac, written in A');
  assert.equal(t.store.state.grants['host_rb'], undefined);
  assert.equal(t.from('cv_a', anna, { type: 'grant.changed', host: 'host_nowhere', person: 'p_bea', level: 3 }), undefined, 'a Mac no room showed');
  assert.ok(t.from('cv_a', { kind: 'person', id: 'p_other', name: 'O' }, { type: 'grant.changed', host: 'host_ra', person: 'p_bea', level: 2 }), 'a Mac A showed');
});

test('a room cannot make someone else this Mac’s owner, nor name it as another canvas does; a stopped share’s name is no longer this Mac’s', () => {
  const t = setup();
  assert.match(t.lanes.knowRoom('cv_c', { host: 'host_mac_c', owner: { id: 'p_mallory', name: 'M' } }, 'p_local') ?? '', /someone else/);
  assert.ok(!t.lanes.here.owners!.has('p_mallory'));
  assert.ok(!t.lanes.here.hosts!.has('host_mac_c'));
  assert.match(t.lanes.knowRoom('cv_c', { host: 'host_mac_b', owner: { id: 'p_jip', name: 'Jip' } }, 'p_local') ?? '', /another canvas/);
  assert.equal(t.lanes.canvasOfHost('host_mac_b'), 'cv_b');
  // B's share stops: its name leaves here.hosts; the first room's name stays the one levels are kept under.
  t.lanes.sharing = () => ['cv_a'];
  t.lanes.loadHere('p_local');
  assert.deepEqual([...t.lanes.here.hosts!].sort(), ['host_mac']);
  assert.equal(t.lanes.here.host, 'host_mac');
  assert.equal(t.lanes.canvasOfHost('host_mac_b'), undefined);
  assert.deepEqual([...t.lanes.here.owners!].sort(), ['p_jip', 'p_local']);
});

test('what a thread points at and carries is its own canvas’s: drawings, stills, versions, the thread asked instead, a reply’s turn', () => {
  const t = setup();
  assert.ok(t.from('cv_b', anna, stroke('st_bbbbbb', 'lane_rb')));
  assert.ok(t.from('cv_b', system, version('v_bbbbbb', 'lane_rb')));
  assert.ok(t.from('cv_b', system, frame('f_bbbbbb', 'lane_rb', 'v_bbbbbb')));
  assert.ok(t.from('cv_b', anna, thread('th_bbbbbb', 'lane_rb', 'c_bbbbbb')));
  assert.ok(t.from('cv_b', system, { type: 'turn.started', turnId: 'tu_bbbbbb', laneId: 'lane_rb', sessionId: 'sess-b' }));
  t.store.append(anna, stroke('st_l2l2l2', t.L2));
  assert.ok(t.from('cv_a', anna, stroke('st_aaaaaa', 'lane_ra')));
  const opened = (thread: Record<string, unknown>, comment: Record<string, unknown> = {}) => ({ type: 'thread.opened', thread: { id: `th_${Math.random().toString(36).slice(2, 10)}`, anchor: { laneId: 'lane_ra' }, status: 'open', createdAt: 1, ...thread }, comment: { id: `c_${Math.random().toString(36).slice(2, 10)}`, author: anna, text: 'look', mentions: [], createdAt: 1, ...comment } }) as unknown as Op;
  const withId = (op: Op) => { const o = op as unknown as { thread: { id: string }; comment: { threadId: string } }; o.comment.threadId = o.thread.id; return op; };
  for (const [what, op] of [
    ['B’s drawing', withId(opened({ strokes: ['st_bbbbbb'] }))],
    ['a private project’s drawing', withId(opened({ strokes: ['st_l2l2l2'] }))],
    ['B’s version', withId(opened({ versionId: 'v_bbbbbb' }))],
    ['B’s still as its picture', withId(opened({ anchor: { laneId: 'lane_ra', web: { referenceFrameId: 'f_bbbbbb', path: '/', viewport: { width: 1, height: 1 }, scroll: { x: 0, y: 0 }, rect: { x: 0, y: 0, width: 1, height: 1 } } } }))],
    ['asked instead of B’s thread', withId(opened({ askedFrom: 'th_bbbbbb' }))],
    ['a reply naming B’s turn', withId(opened({}, { author: { kind: 'agent', agent: 'claude', laneId: 'lane_ra' }, reply: { status: 'done', turnId: 'tu_bbbbbb' } }))],
  ] as [string, Op][]) assert.equal(t.from('cv_a', anna, op), undefined, what);
  assert.ok(t.from('cv_a', anna, withId(opened({ strokes: ['st_aaaaaa'] }))), 'its own drawing');
});

test('a take cannot stand for a lane: a take id that is B’s lane, a private lane or a thread is refused, and so is a lane under a take’s id', () => {
  const t = setup();
  assert.ok(t.from('cv_b', anna, thread('th_bbbbbb', 'lane_rb', 'c_bbbbbb')));
  assert.ok(t.from('cv_a', anna, { type: 'iteration.asked', iteration: { id: 'it_aaaaaa', laneId: 'lane_ra', anchor: { screenId: 'Home' }, prompt: 'x', count: 2 } }));
  for (const [what, id] of [['B’s lane', 'lane_rb'], ['a project shared nowhere', t.L2], ['this Mac’s project shared to B', t.L3], ['B’s thread', 'th_bbbbbb']] as const) {
    assert.equal(t.from('cv_a', system, { type: 'iteration.planned', iterationId: 'it_aaaaaa', fromVersionId: 'v_none00', takes: [{ id, letter: 'A', direction: 'x' }] }), undefined, `a take under ${what}’s id`);
  }
  for (const id of ['lane_rb', t.L2, t.L3]) assert.equal(t.store.state.takeOf[id], undefined);
  // So B's lane stays B's: its entries are taken, A cannot comment on it.
  assert.ok(t.from('cv_b', anna, thread('th_bbbbb2', 'lane_rb')));
  assert.equal(t.from('cv_a', anna, thread('th_aaaaa2', 'lane_rb')), undefined);
  // A take of A's own, then a lane under its id, from either room.
  assert.ok(t.from('cv_a', system, { type: 'iteration.planned', iterationId: 'it_aaaaaa', fromVersionId: 'v_none00', takes: [{ id: 'tk_aaaaaa', letter: 'A', direction: 'x' }] }));
  const lane = (host: string, repo: string): Lane => ({ id: 'tk_aaaaaa', title: 'Taken', platform: 'web', repoRoot: '/x', branch: 'main', owner: 'p_other', host, repo, createdAt: 1 });
  assert.equal(t.from('cv_b', system, { type: 'lane.registered', lane: lane('host_rb', 'cv_b') }), undefined, 'B registering a lane under A’s take');
  assert.equal(t.from('cv_a', system, { type: 'lane.registered', lane: lane('host_ra', 'cv_a') }), undefined, 'nor A itself');
  assert.equal(t.store.state.lanes['tk_aaaaaa'], undefined);
});

test('one namespace: for every pair of kinds, a record of one kind under an id another kind holds is refused', () => {
  const t = setup();
  let n = 0;
  const fresh = (prefix = 'x') => `${prefix}_${(++n).toString().padStart(6, '0')}`;
  const makers: Record<Exclude<RecordKind, 'device'>, (id: string, canvas: 'cv_a' | 'cv_b') => [Actor, Op][]> = {
    lane: (id, canvas) => [[system, { type: 'lane.registered', lane: { id, title: id, platform: 'web', repoRoot: '/x', branch: 'main', owner: 'p_other', host: canvas === 'cv_a' ? 'host_ra' : 'host_rb', repo: canvas, createdAt: 1 } }]],
    take: (id, canvas) => { const it = fresh('it'); const lane = canvas === 'cv_a' ? 'lane_ra' : 'lane_rb'; return [[anna, { type: 'iteration.asked', iteration: { id: it, laneId: lane, anchor: { screenId: 'Home' }, prompt: 'x', count: 2 } }], [system, { type: 'iteration.planned', iterationId: it, fromVersionId: fresh('v'), takes: [{ id, letter: 'A', direction: 'x' }] }]]; },
    iteration: (id, canvas) => [[anna, { type: 'iteration.asked', iteration: { id, laneId: canvas === 'cv_a' ? 'lane_ra' : 'lane_rb', anchor: { screenId: 'Home' }, prompt: 'x', count: 2 } }]],
    version: (id, canvas) => [[system, version(id, canvas === 'cv_a' ? 'lane_ra' : 'lane_rb')]],
    frame: (id, canvas) => { const v = fresh('v'), lane = canvas === 'cv_a' ? 'lane_ra' : 'lane_rb'; return [[system, version(v, lane)], [system, frame(id, lane, v)]]; },
    thread: (id, canvas) => [[anna, thread(id, canvas === 'cv_a' ? 'lane_ra' : 'lane_rb', fresh('c'))]],
    comment: (id, canvas) => [[anna, thread(fresh('th'), canvas === 'cv_a' ? 'lane_ra' : 'lane_rb', id)]],
    stroke: (id, canvas) => [[anna, stroke(id, canvas === 'cv_a' ? 'lane_ra' : 'lane_rb')]],
    media: (id, canvas) => [[anna, media(id, canvas === 'cv_a' ? 'lane_ra' : 'lane_rb')]],
    turn: (id, canvas) => [[system, { type: 'turn.started', turnId: id, laneId: canvas === 'cv_a' ? 'lane_ra' : 'lane_rb', sessionId: fresh('sess') }]],
    session: (id, canvas) => [[system, { type: 'turn.started', turnId: fresh('tu'), laneId: canvas === 'cv_a' ? 'lane_ra' : 'lane_rb', sessionId: id }]],
    approval: (id, canvas) => { const s = fresh('sess'), lane = canvas === 'cv_a' ? 'lane_ra' : 'lane_rb'; return [[system, { type: 'turn.started', turnId: fresh('tu'), laneId: lane, sessionId: s }], [system, { type: 'approval.needed', laneId: lane, sessionId: s, requestId: id, tool: 'Bash', summary: 'x' }]]; },
  };
  const send = (canvas: 'cv_a' | 'cv_b', steps: [Actor, Op][]) => steps.map(([actor, op]) => t.from(canvas, actor, op));
  const kinds = Object.keys(makers) as Exclude<RecordKind, 'device'>[];
  // Held by B, of every kind; a browser too (its id is its key's and person's, so it can be held, never chosen).
  const held: [RecordKind, string][] = kinds.map((kind) => { const id = fresh('id'); const sent = send('cv_b', makers[kind](id, 'cv_b')); assert.ok(sent.every(Boolean), `B makes a ${kind}`); return [kind, id]; });
  const k = key(), deviceId = deviceIdOf(k, 'p_anna');
  assert.ok(t.from('cv_b', anna, { type: 'device.offered', personId: 'p_anna', deviceId, publicKey: k, name: 'Safari' }));
  held.push(['device', deviceId]);
  let pairs = 0;
  for (const make of kinds) for (const [kind, id] of held) {
    if (kind === make) continue;
    const steps = makers[make](id, 'cv_a');
    const sent = send('cv_a', steps);
    assert.ok(sent.slice(0, -1).every(Boolean), `${make} under a ${kind}'s id: what comes before it is taken`);
    assert.equal(sent.at(-1), undefined, `A making a ${make} under the id of B's ${kind}`);
    pairs++;
  }
  assert.equal(pairs, kinds.length * kinds.length);
});

test('a project moved from one canvas to another: what was made on it goes with it, and the canvas before has no more say', () => {
  const t = setup();
  assert.ok(t.from('cv_a', anna, thread('th_moved1', t.L, 'c_moved1')));
  // L stops being shared to A and is shared to B.
  t.devices.sharedOn = (canvas) => (canvas === 'cv_b' ? [t.L, t.L3] : []);
  assert.ok(t.from('cv_b', anna, comment('c_moved2', 'th_moved1')), 'B’s reply in the thread A’s member started there');
  assert.ok(t.from('cv_b', anna, { type: 'thread.seen', threadId: 'th_moved1' }));
  assert.equal(t.from('cv_a', anna, comment('c_moved3', 'th_moved1')), undefined, 'A has no more say in it');
  assert.equal(t.from('cv_a', anna, { type: 'thread.resolved', threadId: 'th_moved1' }), undefined);
  assert.equal(t.from('cv_a', anna, thread('th_moved4', t.L)), undefined, 'nor a new thread on it');
});

test('whose Mac this is changes only to the person its owner names, never to whoever welcomes it next, and the choice waits across a restart', () => {
  const t = setup();
  t.lanes.sharing = () => ['cv_a', 'cv_b', 'cv_c', 'cv_d'];
  // A room names Bea: refused, and the conflict is kept with both names and her checked email.
  assert.match(t.lanes.knowRoom('cv_c', { host: 'host_mac_c', owner: { id: 'p_bea', name: 'Bea', email: 'bea@example.com' } }, 'p_local') ?? '', /someone else/);
  assert.deepEqual(t.lanes.ownerConflictIn('cv_c')?.named, { id: 'p_bea', name: 'Bea', email: 'bea@example.com' });
  assert.equal(t.lanes.ownerConflictIn('cv_c')?.current?.id, 'p_jip');
  // Another room naming Mallory welcomes first: it does not win.
  assert.match(t.lanes.knowRoom('cv_d', { host: 'host_mac_d', owner: { id: 'p_mallory', name: 'M' } }, 'p_local') ?? '', /someone else/);
  assert.equal(t.lanes.macOwner(), 'p_jip');
  // A person no room named cannot be made the owner.
  assert.deepEqual(t.lanes.makeOwner('p_nobody', 'p_local'), { made: [], stopped: [] });
  assert.equal(t.lanes.macOwner(), 'p_jip');
  // Its owner makes Bea the owner: exactly Bea. A and B were welcomed under Jip: they stop now, each waiting for Bea.
  assert.deepEqual(t.lanes.makeOwner('p_bea', 'p_local'), { made: ['cv_c'], stopped: ['cv_a', 'cv_b'] });
  assert.equal(t.lanes.macOwner(), 'p_bea');
  assert.ok(t.lanes.here.owners!.has('p_bea') && !t.lanes.here.owners!.has('p_jip') && !t.lanes.here.owners!.has('p_mallory'));
  assert.equal(t.lanes.ownerConflictIn('cv_c'), undefined);
  assert.deepEqual(t.lanes.ownerConflictIn('cv_a')?.current, { id: 'p_bea', name: 'Bea', email: 'bea@example.com' });
  assert.equal(t.lanes.ownerConflictIn('cv_a')?.named.id, 'p_jip');
  assert.equal(t.store.meta('macOwnerEmail'), 'bea@example.com');
  assert.equal(t.lanes.knowRoom('cv_c', { host: 'host_mac_c', owner: { id: 'p_bea', name: 'Bea' } }, 'p_local'), undefined, 'her room is welcomed now');
  assert.equal(t.store.meta('macOwnerEmail'), undefined, 'a welcome with no email clears the one kept');
  // Mallory's room still is not, and her conflict now says Bea is the owner.
  assert.match(t.lanes.knowRoom('cv_d', { host: 'host_mac_d', owner: { id: 'p_mallory', name: 'M' } }, 'p_local') ?? '', /someone else/);
  assert.equal(t.lanes.ownerConflictIn('cv_d')?.current?.id, 'p_bea');
  // A restart: a new Lanes on the same log keeps the owner and the open choice.
  const again = new Lanes(t.store);
  assert.equal(again.macOwner(), 'p_bea');
  assert.equal(again.ownerConflictIn('cv_d')?.named.id, 'p_mallory');
  // Keeping the owner forgets that canvas's claim.
  again.keepOwner('cv_d');
  assert.equal(again.ownerConflictIn('cv_d'), undefined);
});

test('a fresh Mac has no owner until its owner says yes on its own page: the first room to welcome it does not make one', () => {
  const dir = mkdtempSync(join(tmpdir(), 'avec-first-'));
  try {
    const store = new Store(dir);
    const lanes = new Lanes(store);
    assert.match(lanes.knowRoom('cv_a', { host: 'host_a', owner: { id: 'p_bea', name: 'Bea', email: 'bea@example.com' } }, 'p_local') ?? '', /who owns it/);
    assert.equal(lanes.macOwner(), undefined);
    assert.equal(lanes.ownerConflictIn('cv_a')?.current, undefined);
    assert.equal(lanes.ownerConflictIn('cv_a')?.named.email, 'bea@example.com');
    // A second room naming someone else: also only a question, never an owner.
    assert.match(lanes.knowRoom('cv_b', { host: 'host_b', owner: { id: 'p_mallory', name: 'Bea' } }, 'p_local') ?? '', /who owns it/);
    assert.equal(lanes.macOwner(), undefined);
    // After a restart the question is still there.
    const again = new Lanes(store);
    assert.equal(again.ownerConflictIn('cv_a')?.named.id, 'p_bea');
    // Its owner says yes to Bea: Mallory's room now waits on Bea's choice.
    assert.deepEqual(again.makeOwner('p_bea', 'p_local'), { made: ['cv_a'], stopped: [] });
    assert.equal(again.macOwner(), 'p_bea');
    assert.equal(again.ownerConflictIn('cv_b')?.current?.id, 'p_bea');
    assert.equal(again.knowRoom('cv_a', { host: 'host_a', owner: { id: 'p_bea', name: 'Bea' } }, 'p_local'), undefined);
    store.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a room asked again that names this Mac’s own owner leaves no choice behind, and never one naming the owner as someone else', () => {
  const t = setup();
  assert.match(t.lanes.knowRoom('cv_c', { host: 'host_mac_c', owner: { id: 'p_bea', name: 'Bea', email: 'bea@example.com' } }, 'p_local') ?? '', /someone else/);
  assert.equal(t.lanes.ownerConflictIn('cv_c')?.named.id, 'p_bea');
  // The link changed back: the room names Jip, who owns this Mac.
  assert.equal(t.lanes.askOwner('cv_c', { id: 'p_jip', name: 'Jip' }), undefined);
  assert.equal(t.lanes.ownerConflictIn('cv_c'), undefined);
});
