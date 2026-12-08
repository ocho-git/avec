import assert from 'node:assert/strict';
import { test } from 'node:test';
import { replay, versionName, type Frame, type Op, type Version } from '@avec/protocol';
import { changeLabel, filesLabel, framesAsOf, framesOfVersion, percent, sourceLabel, versionForReply, versionsOf } from '../src/model/versions.ts';
import { changedSinceLook, createSeenStore } from '../src/model/seen.ts';
import { timeAgo } from '../src/model/time.ts';
import { frame, log, map } from './helpers.ts';

const lane = { id: 'lane', title: 'Test', platform: 'ios' as const, repoRoot: '/tmp/x', branch: 'main', owner: 'local', createdAt: 0 };
const version = (n: number, more: Partial<Version> = {}): Version => ({ id: `v${n}`, laneId: 'lane', n, kind: 'turn', tree: 't', files: [], summary: `turn ${n}`, createdAt: n * 1000, ...more });
const at = (id: string, v: number, subject: Frame['subject'], more: Partial<Frame> = {}) => frame(id, subject, { versionId: `v${v}`, ...more });

const list = { screenId: 'List', stateId: 'default' };
const detail = { screenId: 'Detail', stateId: 'default' };
const step = { screenId: 'List', flowId: 'open', stepIndex: 0 };

const ops: Op[] = [
  { type: 'lane.registered', lane },
  { type: 'map.updated', laneId: 'lane', map },
  { type: 'version.created', version: version(1) },
  { type: 'frame.captured', frame: at('list1', 1, list) },
  { type: 'frame.captured', frame: at('step1', 1, step, { source: 'flow' }) },
  { type: 'version.created', version: version(2, { turnId: 'turn_a', files: [{ path: 'A.swift', status: 'M', source: 'tool' }] }) },
  { type: 'frame.captured', frame: at('list2', 2, list, { change: { fromFrameId: 'list1', boxes: [{ x: 1, y: 2, width: 3, height: 4 }], ratio: 0.01 } }) },
  { type: 'frame.captured', frame: at('step2', 2, step, { source: 'flow', change: { fromFrameId: 'step1', boxes: [], ratio: 0.004 } }) },
  { type: 'version.created', version: version(3) },
  { type: 'frame.captured', frame: at('detail3', 3, detail) },
];
const state = replay(log(ops));

test('versions come newest first', () => {
  assert.deepEqual(versionsOf(state, 'lane').map((v) => v.n), [3, 2, 1]);
  assert.deepEqual(versionsOf(state, 'other'), []);
});

test('the canvas as of a version: per subject, the newest frame at or below it', () => {
  const ids = (n?: number) => framesAsOf(state, 'lane', n).map((f) => f.id).sort();
  assert.deepEqual(ids(), ['detail3', 'list2', 'step2']);
  assert.deepEqual(ids(3), ['detail3', 'list2', 'step2']);
  assert.deepEqual(ids(2), ['list2', 'step2']);
  assert.deepEqual(ids(1), ['list1', 'step1']);
  assert.deepEqual(ids(0), []);
});

test('within one version, the later capture wins', () => {
  const again = replay(log([...ops, { type: 'frame.captured', frame: at('detail3b', 3, detail) }]));
  assert.ok(framesAsOf(again, 'lane').some((f) => f.id === 'detail3b'));
  assert.ok(!framesAsOf(again, 'lane').some((f) => f.id === 'detail3'));
});

test('a reply finds its version by turn, or by its own version id', () => {
  assert.equal(versionForReply(state, 'lane', { turnId: 'turn_a' })?.n, 2);
  assert.equal(versionForReply(state, 'lane', { versionId: 'v3' })?.n, 3);
  assert.equal(versionForReply(state, 'lane', { turnId: 'turn_later' }), undefined);
  assert.equal(versionForReply(state, 'lane', {}), undefined);
});

test('frames of a version, for one screen', () => {
  assert.deepEqual(framesOfVersion(state, 'v2').map((f) => f.id).sort(), ['list2', 'step2']);
  assert.deepEqual(framesOfVersion(state, 'v2', 'Detail'), []);
});

test('a preview that changed says so; a flow still only says it was re-captured, with how much', () => {
  assert.deepEqual(changeLabel(state.frames.list2!), { kind: 'changed', text: 'Changed' });
  assert.deepEqual(changeLabel(state.frames.step2!), { kind: 'recaptured', text: 'Re-captured · 0.4%' });
  assert.equal(changeLabel(state.frames.list1!), null);
});

test('shares read as plain percentages', () => {
  assert.equal(percent(0), '0%');
  assert.equal(percent(0.00003), '<0.01%');
  assert.equal(percent(0.0004), '0.04%');
  assert.equal(percent(0.0003), '0.03%');
  assert.equal(percent(0.014), '1.4%');
  assert.equal(percent(0.05), '5%');
  assert.equal(percent(0.37), '37%');
});

test('files read in words', () => {
  assert.equal(sourceLabel('tool'), 'Edited by the agent');
  assert.equal(sourceLabel('git'), 'Found by git');
  assert.equal(filesLabel(1), '1 file');
  assert.equal(filesLabel(3), '3 files');
});

test('changed since the last look: changed stills and new screens not seen; noisy flow stills left out', () => {
  const none = { has: () => false };
  const ids = (seen: { has(id: string): boolean }) => changedSinceLook(state, framesAsOf(state, 'lane'), seen).map((f) => f.id).sort();
  assert.deepEqual(ids(none), ['detail3', 'list2']);
  assert.deepEqual(ids({ has: (id) => id === 'list2' }), ['detail3']);
  // A flow still that changed a lot counts.
  const loud = replay(log([...ops, { type: 'frame.captured', frame: at('step3', 3, step, { source: 'flow', change: { fromFrameId: 'step2', boxes: [], ratio: 0.2 } }) }]));
  assert.ok(changedSinceLook(loud, framesAsOf(loud, 'lane'), none).some((f) => f.id === 'step3'));
});

test('what was seen is kept in storage, and the page works without it', async () => {
  const data = new Map<string, string>();
  const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
  const first = createSeenStore(storage);
  let heard = 0;
  first.subscribe(() => heard++);
  assert.equal(first.add(['a', 'b']), true);
  assert.equal(first.add(['a']), false);
  assert.equal(heard, 1);
  assert.ok(first.has('a') && !first.atOpen.has('a'));
  await new Promise((r) => setTimeout(r, 350));
  const second = createSeenStore(storage);
  assert.ok(second.has('b') && second.atOpen.has('b'));

  const blocked = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } };
  const off = createSeenStore(blocked);
  off.add(['x']);
  assert.ok(off.has('x'));
  const none = createSeenStore(null);
  none.add(['y']);
  assert.ok(none.has('y'));
});

test('times read in words', () => {
  const now = new Date(2026, 10, 22, 15, 0).getTime();
  assert.equal(timeAgo(now - 10_000, now), 'Just now');
  assert.equal(timeAgo(now - 4 * 60_000, now), '4 min ago');
  assert.equal(timeAgo(now - 3 * 3600_000, now), '3 h ago');
  assert.match(timeAgo(new Date(2026, 10, 21, 14, 3).getTime(), now, 'en-GB'), /^Yesterday 14:03$/);
  assert.match(timeAgo(new Date(2026, 10, 12, 9, 5).getTime(), now, 'en-GB'), /^12 Nov 09:05$/);
});

// Before and after on the still ------------------------------------------------------------------

import { BOX_MAX, changeMarks, changedInVersion, compareFor, coverage, mergeBoxes, stillsForReply } from '../src/model/versions.ts';

const SIZE = { width: 402, height: 874 };

test('boxes close together become one', () => {
  const out = mergeBoxes([{ x: 10, y: 10, width: 20, height: 20 }, { x: 40, y: 12, width: 20, height: 20 }, { x: 300, y: 600, width: 10, height: 10 }], SIZE);
  assert.equal(out.most, false);
  assert.deepEqual(out.boxes, [{ x: 10, y: 10, width: 50, height: 22 }, { x: 300, y: 600, width: 10, height: 10 }]);
});

test('never more than six boxes: the nearest merge first', () => {
  const many = Array.from({ length: 14 }, (_, i) => ({ x: 20 + (i % 2) * 300, y: 20 + Math.floor(i / 2) * 120, width: 10, height: 10 }));
  const out = mergeBoxes(many, SIZE);
  assert.ok(out.boxes.length <= BOX_MAX, `${out.boxes.length} boxes`);
  for (const b of many) assert.ok(out.boxes.some((m) => b.x >= m.x && b.y >= m.y && b.x + b.width <= m.x + m.width && b.y + b.height <= m.y + m.height), 'every change is still inside a box');
});

test('when most of the still moved there are no boxes, and it says so', () => {
  // A strip that grew pushed everything below it down: boxes from there to the bottom.
  const pushed = [{ x: 16, y: 200, width: 370, height: 60 }, { x: 16, y: 280, width: 370, height: 200 }, { x: 16, y: 500, width: 370, height: 300 }];
  assert.deepEqual(mergeBoxes(pushed, SIZE), { boxes: [], most: true });
});

test('coverage counts overlaps once', () => {
  assert.equal(coverage([], SIZE), 0);
  const half = { x: 0, y: 0, width: 402, height: 437 };
  assert.ok(Math.abs(coverage([half, half], SIZE) - 0.5) < 0.01);
});

test('a re-captured flow still gets no boxes; a preview does', () => {
  const boxes = [{ x: 10, y: 10, width: 20, height: 20 }];
  assert.deepEqual(changeMarks(at('f', 2, step, { source: 'flow', change: { fromFrameId: 'x', boxes, ratio: 0.01 } })), { boxes: [], most: false });
  assert.deepEqual(changeMarks(at('p', 2, list, { change: { fromFrameId: 'x', boxes, ratio: 0.01 } })).boxes, boxes);
  assert.deepEqual(changeMarks(at('n', 2, list)), { boxes: [], most: false });
});

test('a changed still is compared with the version before', () => {
  assert.deepEqual(compareFor(state, state.frames.list2!), { before: state.frames.list1!, label: 'v1.0' });
  assert.equal(compareFor(state, state.frames.list1!), null);
});

test('opening a replied thread shows the stills it is pinned to that changed in the reply\'s version', () => {
  const frames = framesAsOf(state, 'lane');
  assert.deepEqual(stillsForReply(state, { laneId: 'lane', screenId: 'List', stateId: 'default' }, { turnId: 'turn_a' }, frames), ['list2']);
  // A thread on another state, or a reply whose turn has no version yet: nothing.
  assert.deepEqual(stillsForReply(state, { laneId: 'lane', screenId: 'List', stateId: 'other' }, { turnId: 'turn_a' }, frames), []);
  assert.deepEqual(stillsForReply(state, { laneId: 'lane', screenId: 'List', stateId: 'default' }, { turnId: 'turn_none' }, frames), []);
  assert.deepEqual(stillsForReply(state, { laneId: 'lane', place: { view: 'grid', x: 0, y: 0 } }, { turnId: 'turn_a' }, frames), []);
});

test('what changed in a version: screens first, then re-captured flow steps', () => {
  const { screens, recaptured } = changedInVersion(state, 'v2', 'List');
  assert.deepEqual(screens.map((f) => f.id), ['list2']);
  assert.deepEqual(recaptured.map((f) => f.id), ['step2']);
});

test('a pressed still is shown in its own version: that number, or null when it is the newest', async () => {
  const { versionToShow } = await import('../src/model/versions.ts');
  // list1 was retaken in v2: to see it, the canvas shows v1. detail3 is in the newest version.
  assert.equal(versionToShow(state, state.frames.list1!), 1);
  assert.equal(versionToShow(state, state.frames.list2!), 2);
  assert.equal(versionToShow(state, state.frames.detail3!), null);
  // A still whose version is unknown, or that was retaken within its own version, cannot be shown.
  assert.equal(versionToShow(state, { ...state.frames.list1!, id: 'ghost', versionId: 'v9' }), undefined);
  const again = replay(log([...ops, { type: 'frame.captured', frame: at('detail3b', 3, detail) }]));
  assert.equal(versionToShow(again, again.frames.detail3!), undefined);
});

test('coverage is exact for tiny rectangles, clipped edges and overlaps', () => {
  assert.equal(coverage([{x:0,y:0,width:1,height:1}], {width:1,height:1}), 1);
  assert.equal(coverage([{x:-50,y:-50,width:100,height:100}], {width:100,height:100}), .25);
  assert.equal(coverage([{x:0,y:0,width:75,height:100},{x:25,y:0,width:75,height:100}], {width:100,height:100}), 1);
});

test('corrupt scales and enormous stills cannot lock up change coverage', async () => {
  // Isolate synchronous computation: a future infinite-loop regression must fail, not hang the test runner.
  const { spawnSync } = await import('node:child_process');
  const module = new URL('../src/model/versions.ts', import.meta.url).href;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import { coverage, changeMarks } from ${JSON.stringify(module)};
    const box = {x:0,y:0,width:1e12,height:1e12};
    assert.equal(coverage([box], {width:1e12,height:1e12}), 1);
    for (const width of [Infinity, NaN, 0, -1]) assert.equal(coverage([box], {width,height:874}), 0);
    for (const scale of [null, 0, NaN, Infinity, -1]) {
      changeMarks({source:'preview',image:{width:1206,height:2622,scale},change:{boxes:[box],ratio:1}});
    }
  `], { timeout: 2000, encoding: 'utf8' });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
});

test('a commit of what a version showed shows that version’s stills, under its own name', () => {
  const ver = (id: string, n: number, head: string, tree: string, files: Version['files']): Op => ({ type: 'version.created', version: { id, laneId: 'lane', n, kind: 'turn', tree, head, files, summary: '', createdAt: n } });
  const changed = [{ path: 'A.swift', status: 'M' as const, source: 'tool' as const }];
  const state = replay(log([
    ver('v1', 1, 'a'.repeat(40), 't1', []),
    ver('v2', 2, 'a'.repeat(40), 't2', changed),
    { type: 'frame.captured', frame: frame('menu2', { screenId: 'Menu' }, { versionId: 'v2' }) },
    ver('v3', 3, 'b'.repeat(40), 't2', []),
  ]));
  assert.deepEqual(framesAsOf(state, 'lane', 3).map((f) => f.id), ['menu2']);
  assert.deepEqual(versionsOf(state, 'lane').map((v) => versionName(state, v)), ['v2.0', 'v1.1', 'v1.0']);
});
