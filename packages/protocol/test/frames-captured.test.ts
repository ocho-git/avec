// Several stills of one state in one entry, and a frame's details kept beside the log.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { apply, badShape, emptyState, framesOf, fromHost, MAX_DETAIL_REGIONS, MAX_REGION_TEXT, fitDetails, readDetails, subjectKey, type CanvasState, type Lane, type LogEntry, type Op } from '../src/index.ts';

const lane: Lane = { id: 'lane_aaaaaaaa', title: 'a', platform: 'ios', repoRoot: 'a', branch: 'main', owner: 'p_jip', createdAt: 0 };
const hash = (c: string) => c.repeat(32);
const sizes: Op = {
  type: 'frames.captured',
  common: { laneId: lane.id, versionId: 'v_aaaaaaaa', source: 'preview', title: 'Incident', sourceFile: 'Views/Incident.swift', subject: { screenId: 'Incident', stateId: 'live', appearance: 'light' }, regions: [], sizePreview: true },
  frames: [
    { id: 'f_aaaaaaa1', subject: { screenId: 'Incident', size: 'iPhone SE 3' }, image: { hash: hash('a'), width: 750, height: 1334, scale: 2 }, details: hash('d'), capturedAt: 1 },
    { id: 'f_aaaaaaa2', subject: { screenId: 'Incident', size: 'iPhone Air' }, image: { hash: hash('b'), width: 1260, height: 2736, scale: 3 }, details: hash('e'), capturedAt: 2, change: { fromFrameId: 'f_old00000', boxes: [], ratio: 0.1 } },
  ],
};

test('each part laid over what they share is a whole frame', () => {
  const [se, air] = framesOf(sizes);
  assert.deepEqual(se!.subject, { screenId: 'Incident', stateId: 'live', appearance: 'light', size: 'iPhone SE 3' });
  assert.equal(air!.title, 'Incident');
  assert.equal(air!.change?.ratio, 0.1);
  assert.equal(se!.change, undefined);
  assert.equal(badShape(sizes), undefined);
});

test('a part that does not make a whole frame is refused, as are too many and none', () => {
  const noImage = { ...sizes, frames: [{ id: 'f_aaaaaaa3', subject: { screenId: 'Incident' }, capturedAt: 3 }] } as Op;
  assert.match(badShape(noImage)!, /missing or wrong/);
  assert.match(badShape({ ...sizes, frames: [] } as Op)!, /missing or wrong/);
  const many = { ...sizes, frames: Array.from({ length: 17 }, (_, i) => ({ ...(sizes as { frames: object[] }).frames[0], id: `f_aaaaa${String(i).padStart(3, '0')}` })) } as Op;
  assert.match(badShape(many)!, /missing or wrong/);
  assert.match(badShape({ ...sizes, frames: [{ ...(sizes as { frames: object[] }).frames[0], details: 'not a hash' }] } as Op)!, /missing or wrong/);
});

test('the state holds each still, the newest of each size current', () => {
  const state = emptyState();
  apply(state, { seq: 1, at: 1, actor: { kind: 'system' }, op: { type: 'lane.registered', lane } });
  apply(state, { seq: 2, at: 2, actor: { kind: 'system' }, op: sizes });
  assert.equal(state.frames.f_aaaaaaa1?.details, hash('d'));
  assert.equal(state.current[lane.id]?.[subjectKey({ screenId: 'Incident', stateId: 'live', appearance: 'light', size: 'iPhone Air' })], 'f_aaaaaaa2');
});

test('a room takes them from the Mac whose lane it is, and never under an id it already holds', () => {
  const state: CanvasState = emptyState();
  const jip = { kind: 'person' as const, id: 'p_jip', name: 'Jip' };
  const entry = (seq: number, op: Op): LogEntry => ({ seq, at: seq, actor: { kind: 'system' }, op });
  const registered = fromHost(entry(1, { type: 'lane.registered', lane }), state, 'host_mac', jip);
  assert.notEqual(typeof registered, 'string');
  apply(state, { ...(registered as Omit<LogEntry, 'seq'>), seq: 1 });
  const taken = fromHost(entry(2, sizes), state, 'host_mac', jip);
  assert.notEqual(typeof taken, 'string', String(taken));
  assert.equal(typeof fromHost(entry(2, sizes), state, 'host_other', { ...jip, id: 'p_anna' }), 'string', 'another Mac’s lane');
  apply(state, { ...(taken as Omit<LogEntry, 'seq'>), seq: 2 });
  assert.match(String(fromHost(entry(3, sizes), state, 'host_mac', jip)), /reused id/);
});

test('a reader from before the grouped op leaves it alone', () => {
  // The reducer of an older canvas has no case for it: nothing changes, nothing throws.
  const state = emptyState();
  const before = JSON.stringify(state.frames);
  const unknown = { type: 'something.newer' } as unknown as Op;
  apply(state, { seq: 1, at: 1, actor: { kind: 'system' }, op: unknown });
  assert.equal(JSON.stringify(state.frames), before);
});

test('a still’s details are checked as a frame’s regions are: shape, count and text length', () => {
  const ok = { kind: 'button', frame: { x: 0, y: 0, width: 10, height: 10 }, label: 'Go' };
  assert.deepEqual(readDetails({ regions: [ok], boxes: [{ x: 1, y: 2, width: 3, height: 4 }] }), { regions: [ok], boxes: [{ x: 1, y: 2, width: 3, height: 4 }] });
  assert.deepEqual(readDetails({ regions: [ok] }), { regions: [ok], boxes: [] }, 'no boxes: none');
  assert.equal(readDetails({ regions: [{ kind: 'button' }] }), undefined, 'a region without a frame');
  assert.equal(readDetails({ regions: [{ ...ok, frame: { x: 0, y: 0, width: '10', height: 10 } }] }), undefined, 'a frame that is not numbers');
  assert.equal(readDetails({ regions: [ok], boxes: [{ x: 1 }] }), undefined, 'a box that is not a rectangle');
  assert.equal(readDetails({ regions: Array.from({ length: MAX_DETAIL_REGIONS + 1 }, () => ok) }), undefined, 'too many');
  assert.equal(readDetails('nonsense'), undefined);
  const long = { ...ok, label: 'x'.repeat(MAX_REGION_TEXT + 5) };
  assert.equal((readDetails({ regions: [long] })!.regions[0] as { label: string }).label.length, MAX_REGION_TEXT, 'a page cuts a long text');
  assert.equal(readDetails({ regions: [long] }, false), undefined, 'the Worker refuses it');
});

test('details made to fit on the Mac are taken by every reader, uncut; any text is cut in cut mode, not refused', () => {
  const frame = { x: 0, y: 0, width: 1, height: 1 };
  const long = 'x'.repeat(12_000);
  const fitted = fitDetails({ regions: [{ kind: 'Button', frame, label: long }, { kind: 3, frame }, ...Array.from({ length: MAX_DETAIL_REGIONS + 5 }, () => ({ kind: 'Text', frame }))], boxes: [frame] });
  assert.equal(fitted.regions.length, MAX_DETAIL_REGIONS - 1, 'counted to the cap, the wrong shape left out');
  assert.equal((fitted.regions[0] as { label: string }).label.length, MAX_REGION_TEXT);
  assert.ok(readDetails(fitted, false), 'the Worker takes it as it is');
  const cut = readDetails({ regions: [{ kind: 'Button', frame, label: long }], boxes: [] });
  assert.equal((cut!.regions[0] as { label: string }).label.length, MAX_REGION_TEXT, 'over 10,000 characters: cut, not refused');
});

test('a version’s distance from the default branch is whole numbers, a commit id and a branch name', () => {
  const version = (base: unknown) => ({ type: 'version.created', version: { id: 'v_aaaaaaaa', laneId: 'lane_aaaaaaaa', n: 1, kind: 'turn', tree: 't', files: [], summary: '', createdAt: 1, base } });
  const good = { branch: 'main', commit: 'a'.repeat(40), ahead: 3, behind: 0, files: 2 };
  assert.equal(badShape(version(good)), undefined);
  assert.equal(badShape(version({ ...good, against: 'room', head: 'b'.repeat(64), ahead: 10_000_000 })), undefined, 'the most it counts to, a sha256 head');
  const bads = [{ ...good, ahead: -1 }, { ...good, files: 1.5 }, { ...good, commit: '../x' }, { ...good, branch: 'x'.repeat(301) }, { ...good, branch: 'develop' },
    { ...good, behind: 10_000_001 }, { ...good, files: 1e300 }, { ...good, against: 'mine' }, { ...good, head: 'HEAD' }];
  for (const bad of bads) assert.ok(badShape(version(bad)), JSON.stringify(bad));
  const measured = (base: unknown) => ({ type: 'version.measured', laneId: 'lane_aaaaaaaa', versionId: 'v_aaaaaaaa', base });
  assert.equal(badShape(measured(good)), undefined);
  for (const bad of bads) assert.ok(badShape(measured(bad)), JSON.stringify(bad));
});
